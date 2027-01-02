/**
 * UI Layout Anchor & Dimension Registry.
 *
 * Centralises layout tracking for docked bars, floating panels, and the
 * top-right tray horizontal flyout rail so sibling top-right dialogues
 * displace each other horizontally without occlusion.
 */

import { useSyncExternalStore } from 'react'

export type TopRightCompactFlyoutId = 'adjust_position' | 'settings'

export interface TopRightFlyoutRailSnapshot {
  adjustPositionRight: number
  analyticsRight: number
  isResizing: boolean
  order: TopRightCompactFlyoutId[]
  settingsRight: number
}

export interface UIBreakpoints {
  mobile: number
  smallScreen: number
  tablet: number
}

export interface UILayoutMetrics {
  adjustPositionWidth: number
  gap: number
  margin: number
  mobileNavBarHeight: number
  settingsDrawerRight: number
  settingsDrawerWidth: number
  sidebarWidth: number
  toolbarWidth: number
}

export let UI_BREAKPOINTS: UIBreakpoints = {
  mobile: 768,
  smallScreen: 1280,
  tablet: 1024,
}

export let UI_LAYOUT: UILayoutMetrics = {
  adjustPositionWidth: 316,
  gap: 12,
  margin: 12,
  mobileNavBarHeight: 56,
  settingsDrawerRight: 62,
  settingsDrawerWidth: 288,
  sidebarWidth: 336,
  toolbarWidth: 38,
}

let top_right_rail_docked: Record<TopRightCompactFlyoutId, boolean> = {
  adjust_position: false,
  settings: false,
}
let top_right_rail_listeners = new Set<() => void>()
let top_right_rail_order: TopRightCompactFlyoutId[] = []
let top_right_rail_resizing = new Set<TopRightCompactFlyoutId>()
let top_right_rail_widths: Record<TopRightCompactFlyoutId, number> = {
  adjust_position: UI_LAYOUT.adjustPositionWidth,
  settings: UI_LAYOUT.settingsDrawerWidth,
}
let top_right_rail_snapshot: TopRightFlyoutRailSnapshot = computeTopRightFlyoutRailSnapshot()


/**
 * Computes the immutable right-offset snapshot for all docked top-right tray flyouts,
 * placing the most recently opened compact flyout adjacent to the top-right toolbar
 * and displacing older docked flyouts leftwards with `UI_LAYOUT.gap` spacing.
 *
 * @returns {TopRightFlyoutRailSnapshot}
 */
function computeTopRightFlyoutRailSnapshot (): TopRightFlyoutRailSnapshot {
  //Declare local instance variables
  let adjust_right = UI_LAYOUT.settingsDrawerRight
  let cursor_right = UI_LAYOUT.settingsDrawerRight
  let order: TopRightCompactFlyoutId[] = []
  let settings_right = UI_LAYOUT.settingsDrawerRight

  //Function body
  for (let i = 0; i < top_right_rail_order.length; i++) {
    let id = top_right_rail_order[i]
    if (!top_right_rail_docked[id])
      continue
    order.push(id)
    if (id === 'adjust_position')
      adjust_right = cursor_right
    else if (id === 'settings')
      settings_right = cursor_right
    cursor_right += top_right_rail_widths[id] + UI_LAYOUT.gap
  }

  //Return statement
  return {
    adjustPositionRight: adjust_right,
    analyticsRight: cursor_right,
    isResizing: top_right_rail_resizing.size > 0,
    order,
    settingsRight: settings_right,
  }
}


/**
 * Recomputes the top-right flyout rail snapshot and notifies subscribed React hooks
 * strictly when layout offsets, order, or active resize state changed.
 *
 * @returns {void}
 */
function emitTopRightFlyoutRailChange (): void {
  //Declare local instance variables
  let next = computeTopRightFlyoutRailSnapshot()
  let prev = top_right_rail_snapshot
  let same_order = prev.order.length === next.order.length

  //Function body
  if (same_order) {
    for (let i = 0; i < prev.order.length; i++) {
      if (prev.order[i] !== next.order[i]) {
        same_order = false
        break
      }
    }
  }

  if (
    same_order &&
    prev.adjustPositionRight === next.adjustPositionRight &&
    prev.analyticsRight === next.analyticsRight &&
    prev.isResizing === next.isResizing &&
    prev.settingsRight === next.settingsRight
  ) {
    return
  }

  top_right_rail_snapshot = next
  top_right_rail_listeners.forEach((arg0_fn) => {
    try {
      arg0_fn()
    } catch {}
  })
}


/**
 * Computes right offset for the Analytics view panel with guaranteed standard gap.
 *
 * @param {boolean} arg0_is_settings_drawer_open
 *
 * @returns {number}
 */
export function getAnalyticsPanelRightOffset (arg0_is_settings_drawer_open: boolean): number {
  //Convert from parameters
  let is_settings_drawer_open = arg0_is_settings_drawer_open

  //Declare local instance variables
  let taken = getRightbarTakenWidth(is_settings_drawer_open)

  //Return statement
  return taken + UI_LAYOUT.gap
}


/**
 * Calculates bottom clearance for elements docked above the bottombar (TimelineBar).
 *
 * @param {number} arg0_timeline_height
 * @param {boolean} [arg1_is_visible=true]
 *
 * @returns {number}
 */
export function getBottombarClearance (arg0_timeline_height: number, arg1_is_visible?: boolean): number {
  //Convert from parameters
  let is_visible = (arg1_is_visible !== undefined) ? arg1_is_visible : true
  let timeline_height = arg0_timeline_height

  //Guard clauses
  if (!is_visible)
    return UI_LAYOUT.margin

  //Return statement
  return Math.max(UI_LAYOUT.margin, timeline_height + UI_LAYOUT.margin)
}


/**
 * Calculates bottom clearance for elements docked above the rightbar (MapmodesTray).
 *
 * @param {number} arg0_bottom_clearance
 * @param {number} arg1_mapmodes_height
 *
 * @returns {number}
 */
export function getMapmodesClearance (arg0_bottom_clearance: number, arg1_mapmodes_height: number): number {
  //Convert from parameters
  let bottom_clearance = arg0_bottom_clearance
  let mapmodes_height = arg1_mapmodes_height

  //Return statement
  return bottom_clearance + mapmodes_height + UI_LAYOUT.gap
}


/**
 * Calculates the left boundary of the flexible residual space between sidebars.
 *
 * @param {boolean} arg0_is_sidebar_visible
 * @param {number} [arg1_sidebar_width]
 *
 * @returns {number}
 */
export function getResidualLeft (arg0_is_sidebar_visible: boolean, arg1_sidebar_width?: number): number {
  //Convert from parameters
  let is_sidebar_visible = arg0_is_sidebar_visible
  let sidebar_width = (arg1_sidebar_width !== undefined) ? arg1_sidebar_width : UI_LAYOUT.sidebarWidth

  //Guard clauses
  if (!is_sidebar_visible)
    return UI_LAYOUT.margin

  //Return statement
  return UI_LAYOUT.margin + sidebar_width + UI_LAYOUT.gap
}


/**
 * Calculates the right boundary offset of the flexible residual space between sidebars.
 *
 * @param {boolean} [arg0_is_settings_drawer_open=false]
 *
 * @returns {number}
 */
export function getResidualRight (arg0_is_settings_drawer_open?: boolean): number {
  //Convert from parameters
  let is_settings_drawer_open = Boolean(arg0_is_settings_drawer_open)

  //Guard clauses
  if (is_settings_drawer_open)
    return UI_LAYOUT.settingsDrawerRight + UI_LAYOUT.settingsDrawerWidth + UI_LAYOUT.gap

  //Return statement
  return UI_LAYOUT.margin + UI_LAYOUT.toolbarWidth + UI_LAYOUT.gap
}


/**
 * Computes total taken width from the right edge for right-docked elements.
 *
 * @param {boolean} arg0_is_settings_drawer_open
 *
 * @returns {number}
 */
export function getRightbarTakenWidth (arg0_is_settings_drawer_open: boolean): number {
  //Convert from parameters
  let is_settings_drawer_open = arg0_is_settings_drawer_open

  //Guard clauses
  if (is_settings_drawer_open)
    return UI_LAYOUT.settingsDrawerRight + UI_LAYOUT.settingsDrawerWidth

  //Return statement
  return UI_LAYOUT.margin + UI_LAYOUT.toolbarWidth
}


/**
 * Offset from left screen edge for overlays adjacent to the floating sidebar.
 *
 * @returns {number}
 */
export function getSidebarOverlayLeft (): number {
  //Return statement
  return UI_LAYOUT.margin + UI_LAYOUT.sidebarWidth + UI_LAYOUT.gap
}


/**
 * Returns the latest immutable snapshot of horizontal right offsets for docked top-right flyouts.
 *
 * @returns {TopRightFlyoutRailSnapshot}
 */
export function getTopRightFlyoutRailSnapshot (): TopRightFlyoutRailSnapshot {
  //Return statement
  return top_right_rail_snapshot
}


/**
 * Registers or removes a compact top-right flyout (`'settings'` or `'adjust_position'`) in the
 * horizontal top-right rail. Newly docked flyouts take slot 0 beside the top-right toolbar and
 * displace existing docked flyouts leftwards.
 *
 * @param {TopRightCompactFlyoutId} arg0_id
 * @param {boolean} arg1_docked
 * @param {number} [arg2_width]
 *
 * @returns {void}
 */
export function setTopRightFlyoutDocked (
  arg0_id: TopRightCompactFlyoutId,
  arg1_docked: boolean,
  arg2_width?: number
): void {
  //Convert from parameters
  let docked = Boolean(arg1_docked)
  let id = arg0_id
  let width = arg2_width

  //Declare local instance variables
  let was_docked = top_right_rail_docked[id]

  //Function body
  if (width !== undefined && Number.isFinite(width) && width > 0)
    top_right_rail_widths[id] = Math.round(width)

  if (docked) {
    top_right_rail_docked[id] = true
    if (!was_docked) {
      top_right_rail_order = [
        id,
        ...top_right_rail_order.filter((arg0_other) => arg0_other !== id),
      ]
    }
  } else {
    top_right_rail_docked[id] = false
    top_right_rail_resizing.delete(id)
    top_right_rail_order = top_right_rail_order.filter((arg0_other) => arg0_other !== id)
  }

  emitTopRightFlyoutRailChange()
}


/**
 * Marks whether a docked top-right flyout is actively being drag-resized so displaced siblings
 * disable CSS right-offset transitions and track width changes with zero lag.
 *
 * @param {TopRightCompactFlyoutId} arg0_id
 * @param {boolean} arg1_resizing
 *
 * @returns {void}
 */
export function setTopRightFlyoutResizing (arg0_id: TopRightCompactFlyoutId, arg1_resizing: boolean): void {
  //Convert from parameters
  let id = arg0_id
  let resizing = Boolean(arg1_resizing)

  //Function body
  if (resizing)
    top_right_rail_resizing.add(id)
  else
    top_right_rail_resizing.delete(id)

  emitTopRightFlyoutRailChange()
}


/**
 * Updates the live docked width of a top-right compact flyout so flyouts displaced to its left
 * maintain an exact `UI_LAYOUT.gap` separation.
 *
 * @param {TopRightCompactFlyoutId} arg0_id
 * @param {number} arg1_width
 *
 * @returns {void}
 */
export function setTopRightFlyoutWidth (arg0_id: TopRightCompactFlyoutId, arg1_width: number): void {
  //Convert from parameters
  let id = arg0_id
  let width = Math.round(arg1_width)

  //Guard clauses
  if (!Number.isFinite(width) || width <= 0)
    return
  if (top_right_rail_widths[id] === width)
    return

  //Function body
  top_right_rail_widths[id] = width
  emitTopRightFlyoutRailChange()
}


/**
 * Subscribes a listener to top-right flyout rail layout changes.
 *
 * @param {() => void} arg0_listener
 *
 * @returns {() => void}
 */
export function subscribeTopRightFlyoutRail (arg0_listener: () => void): () => void {
  //Convert from parameters
  let listener = arg0_listener

  //Function body
  top_right_rail_listeners.add(listener)

  //Return statement
  return () => {
    top_right_rail_listeners.delete(listener)
  }
}


/**
 * React hook returning the live horizontal right offsets for all docked top-right tray flyouts.
 *
 * @returns {TopRightFlyoutRailSnapshot}
 */
export function useTopRightFlyoutRail (): TopRightFlyoutRailSnapshot {
  //Return statement
  return useSyncExternalStore(
    subscribeTopRightFlyoutRail,
    getTopRightFlyoutRailSnapshot,
    getTopRightFlyoutRailSnapshot
  )
}


