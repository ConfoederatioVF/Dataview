/**
 * Shared monotonic z-index focus manager for docked/floating UI surfaces (Sidebar,
 * Mapmodes Tray, Timeline Bar, Legends, Analytics Drawer, Settings Drawer, Top-Right
 * Toolbar, Overlay Date) and active Graph Overlay compositor windows.
 *
 * Keeps all interactive UI surfaces within `[25..750]` (auto-compacting whenever the
 * counter nears the upper bound) so clicking any UI surface reliably raises it above
 * active Graph Overlays without ever colliding with hover tooltips (`900`), floating
 * popout windows (`1000+`), selects (`9500`), context menus (`9600`), or tooltips (`9700`).
 *
 * @module core/framework/utils/ui_surface_z
 */

import { useCallback, useEffect, useState } from 'react'

let BASE_SURFACE_Z = 25
let MAX_SURFACE_Z = 750

let listeners = new Set<() => void>()
let next_surface_z = 50
let surface_z_map = new Map<string, number>()


/**
 * Re-indexes all registered surfaces densely from `BASE_SURFACE_Z` while preserving
 * their relative stacking order whenever `next_surface_z` approaches `MAX_SURFACE_Z`.
 *
 * @returns {void}
 */
function compactSurfaceZOrder (): void {
  //Declare local instance variables
  let entries = Array.from(surface_z_map.entries()).sort((arg0_a, arg1_b) => arg0_a[1] - arg1_b[1])

  //Function body
  for (let i = 0; i < entries.length; i++)
    surface_z_map.set(entries[i][0], BASE_SURFACE_Z + i)

  next_surface_z = BASE_SURFACE_Z + entries.length + 1
}


/**
 * Notifies all subscribed React hooks that surface stacking order has changed.
 *
 * @returns {void}
 */
function emitSurfaceZChange (): void {
  listeners.forEach((arg0_fn) => {
    try {
      arg0_fn()
    } catch {}
  })
}


/**
 * Brings the named UI surface or overlay window above every other registered UI surface.
 *
 * @param {string} arg0_surface_id
 *
 * @returns {number}
 */
export function bringUiSurfaceToFront (arg0_surface_id: string): number {
  //Convert from parameters
  let surface_id = arg0_surface_id

  //Guard clauses
  if (!surface_id)
    return next_surface_z

  //Declare local instance variables
  let current_z = surface_z_map.get(surface_id)
  let max_other_z = BASE_SURFACE_Z - 1

  //Function body
  surface_z_map.forEach((arg0_z, arg1_id) => {
    if (arg1_id !== surface_id && arg0_z > max_other_z)
      max_other_z = arg0_z
  })

  if (current_z !== undefined && current_z > max_other_z)
    return current_z

  if (next_surface_z >= MAX_SURFACE_Z)
    compactSurfaceZOrder()

  next_surface_z += 1
  surface_z_map.set(surface_id, next_surface_z)
  emitSurfaceZChange()

  //Return statement
  return next_surface_z
}


/**
 * Reads the current z-index of a registered UI surface, initialising it to `arg1_default_z`
 * if not yet registered.
 *
 * @param {string} arg0_surface_id
 * @param {number} [arg1_default_z=30]
 *
 * @returns {number}
 */
export function getUiSurfaceZ (arg0_surface_id: string, arg1_default_z: number = 30): number {
  //Convert from parameters
  let default_z = Math.max(BASE_SURFACE_Z, Math.min(MAX_SURFACE_Z, Math.round(arg1_default_z)))
  let surface_id = arg0_surface_id

  //Guard clauses
  if (!surface_id)
    return default_z

  //Function body
  let existing = surface_z_map.get(surface_id)
  if (existing !== undefined)
    return existing

  surface_z_map.set(surface_id, default_z)
  if (default_z >= next_surface_z)
    next_surface_z = Math.min(MAX_SURFACE_Z, default_z + 1)

  //Return statement
  return default_z
}


/**
 * Returns whether `arg0_surface_a` currently stacks strictly above `arg1_surface_b`.
 *
 * @param {string} arg0_surface_a
 * @param {string} arg1_surface_b
 * @param {number} [arg2_default_a=30]
 * @param {number} [arg3_default_b=30]
 *
 * @returns {boolean}
 */
export function isUiSurfaceAbove (
  arg0_surface_a: string,
  arg1_surface_b: string,
  arg2_default_a: number = 30,
  arg3_default_b: number = 30
): boolean {
  //Return statement
  return getUiSurfaceZ(arg0_surface_a, arg2_default_a) > getUiSurfaceZ(arg1_surface_b, arg3_default_b)
}


/**
 * Subscribes a React component to dynamic click-to-front z-index stacking for a named UI surface.
 *
 * @param {string} arg0_surface_id
 * @param {number} [arg1_initial_z=30]
 * @param {{ bringToFrontOnMount?: boolean }} [arg2_options]
 *
 * @returns {{ bringToFront: () => void; zIndex: number }}
 */
export function useUiSurfaceZ (
  arg0_surface_id: string,
  arg1_initial_z: number = 30,
  arg2_options?: { bringToFrontOnMount?: boolean }
): { bringToFront: () => void; zIndex: number } {
  //Convert from parameters
  let bring_on_mount = Boolean(arg2_options?.bringToFrontOnMount)
  let initial_z = arg1_initial_z
  let surface_id = arg0_surface_id

  //Declare local instance variables
  let [z_index, set_z_index] = useState<number>(() => (
    bring_on_mount ? bringUiSurfaceToFront(surface_id) : getUiSurfaceZ(surface_id, initial_z)
  ))

  //Function body
  useEffect(() => {
    let sync = () => {
      let current = getUiSurfaceZ(surface_id, initial_z)
      set_z_index((arg0_prev) => (arg0_prev === current ? arg0_prev : current))
    }

    sync()
    listeners.add(sync)

    return () => {
      listeners.delete(sync)
    }
  }, [initial_z, surface_id])

  let bring_to_front = useCallback(() => {
    let next_z = bringUiSurfaceToFront(surface_id)
    set_z_index((arg0_prev) => (arg0_prev === next_z ? arg0_prev : next_z))
  }, [surface_id])

  //Return statement
  return {
    bringToFront: bring_to_front,
    zIndex: z_index,
  }
}
