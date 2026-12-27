/**
 * View state and camera projection management hook for Deck.gl MapViewer.
 */

import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import { MapView, OrbitView } from '@deck.gl/core'
import { MAP_CONFIG } from '@common'
import type { HeightmapConfig, ProjectionType } from '@framework/geopng/types.ts'
import { emitStadesterViewStateSync } from '@framework/stadester/use_stadester_worker.ts'
import {
  applyCameraLngLatToViewState,
  extractCameraLngLat,
  type UrlCameraState,
} from '@framework/utils/url_state.ts'
import {
  SmoothGlobeController,
  SmoothGlobeView,
  SmoothMapController,
  SmoothOrbitController,
  resetSmoothPinchState,
} from './smooth_controllers'

export interface MapCameraSnapshot {
  camera: UrlCameraState
  projection: ProjectionType
}

type MapCameraListener = (arg0_snapshot: MapCameraSnapshot) => void
type MapPositionLockListener = (arg0_locked: boolean) => void

let active_map_camera_applier: ((arg0_patch: Partial<UrlCameraState>) => void) | null = null
let active_map_view_resetter: (() => void) | null = null
let is_map_position_locked = false
let latest_map_camera_snapshot: MapCameraSnapshot = {
  camera: {
    bearing: 0,
    lat: 20,
    lng: 0,
    pitch: 0,
    zoom: 1.2,
  },
  projection: 'Mercator',
}
let map_camera_listeners = new Set<MapCameraListener>()
let map_position_lock_listeners = new Set<MapPositionLockListener>()


/**
 * Applies a partial geographic camera update (`lng`, `lat`, `zoom`, `bearing`, `pitch`)
 * directly to the active map projection view state.
 *
 * @param {Partial<UrlCameraState>} arg0_patch
 *
 * @returns {void}
 */
export function applyLiveMapCameraPatch (arg0_patch: Partial<UrlCameraState>): void {
  //Convert from parameters
  let patch = arg0_patch

  //Guard clauses
  if (is_map_position_locked || !active_map_camera_applier)
    return

  //Function body
  active_map_camera_applier(patch)
}


/**
 * Returns the latest live geographic camera snapshot and active projection.
 *
 * @returns {MapCameraSnapshot}
 */
export function getLatestMapCameraSnapshot (): MapCameraSnapshot {
  //Return statement
  return {
    camera: { ...latest_map_camera_snapshot.camera },
    projection: latest_map_camera_snapshot.projection,
  }
}


/**
 * Returns whether the map camera position is currently locked.
 *
 * @returns {boolean}
 */
export function getMapPositionLocked (): boolean {
  //Return statement
  return is_map_position_locked
}


/**
 * Registers the active map viewer reset handler so HUD and Info controls invoke identical view resets.
 *
 * @param {(() => void) | null} arg0_resetter
 *
 * @returns {void}
 */
export function registerLiveMapViewResetter (arg0_resetter: (() => void) | null): void {
  //Convert from parameters
  let resetter = arg0_resetter

  //Function body
  active_map_view_resetter = resetter
}


/**
 * Locks or unlocks the current map camera position across all projections.
 *
 * @param {boolean} arg0_locked
 *
 * @returns {void}
 */
export function setMapPositionLocked (arg0_locked: boolean): void {
  //Convert from parameters
  let locked = Boolean(arg0_locked)

  //Guard clauses
  if (is_map_position_locked === locked)
    return

  //Function body
  is_map_position_locked = locked
  if (locked)
    resetSmoothPinchState()
  if (map_position_lock_listeners.size > 0) {
    map_position_lock_listeners.forEach((arg0_listener) => {
      arg0_listener(locked)
    })
  }
}


/**
 * Subscribes to live geographic camera changes for UI controls such as Adjust Position.
 *
 * @param {MapCameraListener} arg0_listener
 *
 * @returns {() => void}
 */
export function subscribeMapCamera (arg0_listener: MapCameraListener): () => void {
  //Convert from parameters
  let listener = arg0_listener

  //Function body
  map_camera_listeners.add(listener)

  //Return statement
  return () => {
    map_camera_listeners.delete(listener)
  }
}


/**
 * Subscribes to map position lock state changes.
 *
 * @param {MapPositionLockListener} arg0_listener
 *
 * @returns {() => void}
 */
export function subscribeMapPositionLock (arg0_listener: MapPositionLockListener): () => void {
  //Convert from parameters
  let listener = arg0_listener

  //Function body
  map_position_lock_listeners.add(listener)

  //Return statement
  return () => {
    map_position_lock_listeners.delete(listener)
  }
}


/**
 * Triggers the active map viewer's Reset View handler when the camera position is unlocked.
 *
 * @returns {void}
 */
export function triggerLiveMapViewReset (): void {
  //Guard clauses
  if (is_map_position_locked || !active_map_view_resetter)
    return

  //Function body
  active_map_view_resetter()
}

export interface MapViewStateOptions {
  allCamerasRef?: React.MutableRefObject<Partial<Record<ProjectionType, UrlCameraState>>>
  cameraStateRef?: React.MutableRefObject<UrlCameraState>
  heightmapConfig: HeightmapConfig
  initialCamera?: Partial<UrlCameraState>
  onCameraCommit?: (arg0_camera: UrlCameraState) => void
  projection: ProjectionType
  registerCameraSetter?: (
    arg0_fn: ((arg0_proj: ProjectionType, arg1_cam: Partial<UrlCameraState>, arg2_is_active?: boolean) => void) | null
  ) => void
}

export interface MapViewStateResult {
  cameraTilt: number
  effectiveViewState: any
  handleDoubleClick: () => void
  handleResetNorth: () => void
  handleResetView: () => void
  handleToggleTilt: () => void
  handleViewStateChange: (arg0_e: any) => void
  handleZoomIn: () => void
  handleZoomOut: () => void
  isPositionLocked: boolean
  projViewStates: Record<ProjectionType, any>
  setProjViewStates: React.Dispatch<React.SetStateAction<Record<ProjectionType, any>>>
  views: any
}

/**
 * Clamps a Mercator viewState's latitude to Deck.gl's valid WebMercatorViewport bounds
 * for the current window height and zoom so initial mount and view resets never trigger
 * a post-mount camera bounceback.
 *
 * @param {any} arg0_vs
 *
 * @returns {any}
 */
function clampMercatorViewState (arg0_vs: any): any {
  //Convert from parameters
  let vs = arg0_vs

  //Guard clauses
  if (!vs || typeof window === 'undefined')
    return vs
  let vp_h = window.innerHeight || 0
  if (vp_h <= 0)
    return vs

  //Declare local instance variables
  let lat = Number.isFinite(vs.latitude) ? vs.latitude : 20
  let zoom = Number.isFinite(vs.zoom) ? vs.zoom : 1.2
  let world_size = 512*Math.pow(2, zoom)

  //Function body
  if (world_size <= vp_h)
    return Math.abs(lat) < 1e-6 ? vs : { ...vs, latitude: 0 }

  let max_merc_offset = Math.max(0, 0.5 - vp_h/(2*world_size))
  let max_lat_rad = 2*Math.atan(Math.exp(2*Math.PI*max_merc_offset)) - Math.PI/2
  let max_lat = Math.min(85.051129, (max_lat_rad*180)/Math.PI)
  let clamped_lat = Math.max(-max_lat, Math.min(max_lat, lat))

  //Return statement
  return Math.abs(clamped_lat - lat) < 1e-6 ? vs : { ...vs, latitude: clamped_lat }
}


/**
 * Manages reactive view states across Mercator, Globe, Equirectangular, and Equal Earth projections.
 *
 * @param {MapViewStateOptions} arg0_options
 *
 * @returns {MapViewStateResult}
 */
export function useMapViewState (arg0_options: MapViewStateOptions): MapViewStateResult {
  //Convert from parameters
  let all_cameras_ref = arg0_options.allCamerasRef
  let camera_state_ref = arg0_options.cameraStateRef
  let heightmap_config = arg0_options.heightmapConfig
  let initial_camera = arg0_options.initialCamera
  let on_camera_commit = arg0_options.onCameraCommit
  let projection = arg0_options.projection
  let register_camera_setter = arg0_options.registerCameraSetter

  //Declare local instance variables
  let camera_tilt: number
  let effective_view_state: any
  let handle_double_click: () => void
  let handle_reset_north: () => void
  let handle_toggle_tilt: () => void
  let handle_view_state_change: (arg0_e: any) => void
  let handle_zoom_in: () => void
  let handle_zoom_out: () => void
  let has_applied_initial_heightmap_ref = useRef<boolean>(false)
  let [position_locked, set_position_locked] = useState<boolean>(() => is_map_position_locked)
  let position_locked_ref = useRef<boolean>(position_locked)
  position_locked_ref.current = position_locked
  let suppress_next_heightmap_tilt_ref = useRef<boolean>(false)
  let on_camera_commit_ref = useRef(on_camera_commit)
  on_camera_commit_ref.current = on_camera_commit
  let [proj_view_states, set_proj_view_states] = useState<Record<ProjectionType, any>>(() => {
    let base_states: Record<ProjectionType, any> = {
      EqualEarth: {
        maxRotationX: 0,
        maxZoom: 10,
        minRotationX: -85,
        minZoom: 0.2,
        rotationOrbit: 0,
        rotationX: 0,
        target: [0, 0, 0],
        zoom: typeof window !== 'undefined'
          ? Math.max(1.5, parseFloat(Math.log2((window.innerHeight*0.96)/180).toFixed(2)))
          : 2.80,
      },
      Equirectangular: {
        maxRotationX: 0,
        maxZoom: 10,
        minRotationX: -85,
        minZoom: 0.2,
        rotationOrbit: 0,
        rotationX: 0,
        target: [0, 0, 0],
        zoom: typeof window !== 'undefined'
          ? Math.max(1.5, parseFloat(Math.log2(window.innerWidth/360).toFixed(2)))
          : 2.83,
      },
      Globe: MAP_CONFIG.mapDefines?.initialGlobe || {
        bearing: 0,
        latitude: 20,
        longitude: 0,
        maxPitch: 85,
        maxZoom: 18,
        minPitch: 0,
        minZoom: 0,
        pitch: 0,
        zoom: 0,
      },
      Mercator: clampMercatorViewState(MAP_CONFIG.mapDefines?.initialMercator || {
        bearing: 0,
        latitude: 20,
        longitude: 0,
        maxPitch: 85,
        maxZoom: 18,
        minPitch: 0,
        minZoom: 0,
        pitch: 0,
        zoom: 1.2,
      }),
    }
    if (initial_camera && Object.keys(initial_camera).length > 0) {
      let applied = applyCameraLngLatToViewState(projection, initial_camera, base_states[projection])
      base_states[projection] = projection === 'Mercator' ? clampMercatorViewState(applied) : applied
    }
    return base_states
  })
  let proj_view_states_ref = useRef(proj_view_states)
  proj_view_states_ref.current = proj_view_states
  let views: any

  //Function body
  useEffect(() => {
    let unsub = subscribeMapPositionLock((arg0_locked) => {
      position_locked_ref.current = arg0_locked
      set_position_locked(arg0_locked)
    })
    return () => {
      unsub()
    }
  }, [])

  useEffect(() => {
    if (!has_applied_initial_heightmap_ref.current) {
      has_applied_initial_heightmap_ref.current = true
      if (heightmap_config.enabled && initial_camera && (initial_camera.pitch !== undefined || initial_camera.lat !== undefined))
        return
    }
    if (suppress_next_heightmap_tilt_ref.current) {
      suppress_next_heightmap_tilt_ref.current = false
      return
    }
    if (position_locked_ref.current)
      return
    if (heightmap_config.enabled) {
      set_proj_view_states((arg0_prev) => ({
        ...arg0_prev,
        EqualEarth: { ...arg0_prev.EqualEarth, rotationX: Math.min(-35, arg0_prev.EqualEarth?.rotationX || -45) },
        Equirectangular: { ...arg0_prev.Equirectangular, rotationX: Math.min(-35, arg0_prev.Equirectangular?.rotationX || -45) },
        Globe: { ...arg0_prev.Globe, bearing: 0, pitch: Math.max(35, arg0_prev.Globe?.pitch || 45) },
        Mercator: { ...arg0_prev.Mercator, pitch: Math.max(35, arg0_prev.Mercator?.pitch || 45) },
      }))
    }
  }, [heightmap_config.enabled, initial_camera?.lat, initial_camera?.pitch, set_proj_view_states])

  //Ensure one-shot programmatic tilt suppression never leaks past the commit in which camera state was imported
  useEffect(() => {
    if (suppress_next_heightmap_tilt_ref.current)
      suppress_next_heightmap_tilt_ref.current = false
  })

  useEffect(() => {
    active_map_camera_applier = (arg0_patch: Partial<UrlCameraState>) => {
      set_proj_view_states((arg0_prev) => {
        let base_vs = arg0_prev[projection]
        let cur_cam = extractCameraLngLat(projection, base_vs)
        let merged_cam: UrlCameraState = {
          bearing: arg0_patch.bearing !== undefined ? arg0_patch.bearing : cur_cam.bearing,
          lat: arg0_patch.lat !== undefined ? arg0_patch.lat : cur_cam.lat,
          lng: arg0_patch.lng !== undefined ? arg0_patch.lng : cur_cam.lng,
          pitch: arg0_patch.pitch !== undefined ? arg0_patch.pitch : cur_cam.pitch,
          zoom: arg0_patch.zoom !== undefined ? arg0_patch.zoom : cur_cam.zoom,
        }
        let next_vs = applyCameraLngLatToViewState(projection, merged_cam, base_vs)
        if (projection === 'Mercator')
          next_vs = clampMercatorViewState(next_vs)
        emitStadesterViewStateSync(projection, next_vs)
        return {
          ...arg0_prev,
          [projection]: next_vs,
        }
      })
    }
    return () => {
      active_map_camera_applier = null
    }
  }, [projection, set_proj_view_states])

  useEffect(() => {
    if (!register_camera_setter)
      return
    register_camera_setter((arg0_proj: ProjectionType, arg1_cam: Partial<UrlCameraState>, arg2_is_active?: boolean) => {
      let is_active = arg2_is_active !== false
      resetSmoothPinchState()
      suppress_next_heightmap_tilt_ref.current = true
      set_proj_view_states((arg0_prev) => {
        let next_vs = applyCameraLngLatToViewState(arg0_proj, arg1_cam, arg0_prev[arg0_proj])
        if (arg0_proj === 'Mercator')
          next_vs = clampMercatorViewState(next_vs)
        if (is_active)
          emitStadesterViewStateSync(arg0_proj, next_vs)
        return {
          ...arg0_prev,
          [arg0_proj]: next_vs,
        }
      })
    })
    return () => {
      register_camera_setter(null)
    }
  }, [register_camera_setter, set_proj_view_states])

  useEffect(() => {
    ;(window as any).__setMapZoom = (arg0_new_zoom: number) => {
      let next_vs = {
        ...proj_view_states_ref.current[projection],
        zoom: arg0_new_zoom,
      }
      emitStadesterViewStateSync(projection, next_vs)
      set_proj_view_states((arg0_prev) => ({
        ...arg0_prev,
        [projection]: {
          ...arg0_prev[projection],
          zoom: arg0_new_zoom,
        },
      }))
    }
    ;(window as any).__setMapCenter = (arg0_lng: number, arg0_lat: number, arg0_zoom?: number) => {
      let cur_vs = proj_view_states_ref.current[projection]
      let next_vs = {
        ...cur_vs,
        latitude: arg0_lat,
        longitude: arg0_lng,
        target: [arg0_lng, arg0_lat, 0],
        zoom: (arg0_zoom !== undefined) ? arg0_zoom : cur_vs?.zoom,
      }
      emitStadesterViewStateSync(projection, next_vs)
      set_proj_view_states((arg0_prev) => ({
        ...arg0_prev,
        [projection]: {
          ...arg0_prev[projection],
          latitude: arg0_lat,
          longitude: arg0_lng,
          target: [arg0_lng, arg0_lat, 0],
          zoom: (arg0_zoom !== undefined) ? arg0_zoom : arg0_prev[projection]?.zoom,
        },
      }))
    }
    return () => {
      delete (window as any).__setMapZoom
      delete (window as any).__setMapCenter
    }
  }, [projection, set_proj_view_states])

  handle_double_click = useCallback(() => {
    if (position_locked_ref.current)
      return
    resetSmoothPinchState()

    let equal_earth_zoom = typeof window !== 'undefined'
      ? Math.max(1.5, parseFloat(Math.log2((window.innerHeight*0.96)/180).toFixed(2)))
      : 2.80
    let equirect_zoom = typeof window !== 'undefined'
      ? Math.max(1.5, parseFloat(Math.log2(window.innerWidth/360).toFixed(2)))
      : 2.83

    set_proj_view_states((arg0_prev) => ({
      ...arg0_prev,
      [projection]:
        (projection === 'Equirectangular')
          ? { maxRotationX: 0, maxZoom: 10, minRotationX: -85, minZoom: 0.2, rotationOrbit: 0, rotationX: 0, target: [0, 0, 0], zoom: equirect_zoom }
          : (projection === 'EqualEarth')
            ? { maxRotationX: 0, maxZoom: 10, minRotationX: -85, minZoom: 0.2, rotationOrbit: 0, rotationX: 0, target: [0, 0, 0], zoom: equal_earth_zoom }
            : (projection === 'Globe')
              ? (MAP_CONFIG.mapDefines?.initialGlobe || { bearing: 0, latitude: 20, longitude: 0, maxPitch: 85, maxZoom: 18, minPitch: 0, minZoom: 0, pitch: 0, zoom: 3 })
              : clampMercatorViewState(MAP_CONFIG.mapDefines?.initialMercator || { bearing: 0, latitude: 20, longitude: 0, maxPitch: 85, maxZoom: 18, minPitch: 0, minZoom: 0, pitch: 0, zoom: 1.2 }),
    }))
  }, [projection, set_proj_view_states])

  handle_reset_north = useCallback(() => {
    if (position_locked_ref.current)
      return
    set_proj_view_states((arg0_prev) => {
      let current = arg0_prev[projection] || {}
      if (projection === 'Mercator' || projection === 'Globe') {
        return {
          ...arg0_prev,
          [projection]: {
            ...current,
            bearing: 0,
          },
        }
      }
      return {
        ...arg0_prev,
        [projection]: {
          ...current,
          rotationOrbit: 0,
        },
      }
    })
  }, [projection, set_proj_view_states])

  handle_toggle_tilt = useCallback(() => {
    if (position_locked_ref.current)
      return
    set_proj_view_states((arg0_prev) => {
      let current = arg0_prev[projection] || {}
      if (projection === 'Mercator' || projection === 'Globe') {
        let is_tilted = (current.pitch || 0) > 10
        return {
          ...arg0_prev,
          [projection]: {
            ...current,
            pitch: is_tilted ? 0 : 45,
          },
        }
      }
      let is_tilted = Math.abs(current.rotationX || 0) > 10
      return {
        ...arg0_prev,
        [projection]: {
          ...current,
          rotationX: is_tilted ? 0 : -45,
        },
      }
    })
  }, [projection, set_proj_view_states])

  handle_view_state_change = useCallback(
    (arg0_e: any) => {
      //Convert from parameters
      let next_view_state = arg0_e.viewState

      //Guard clauses
      if (position_locked_ref.current)
        return

      //Function body
      if (projection === 'Globe') {
        let bearing = next_view_state.bearing ?? 0
        let clamped_lat = Math.max(-85, Math.min(85, next_view_state.latitude ?? 0))
        bearing = ((bearing + 180)%360 + 360)%360 - 180

        next_view_state = {
          ...next_view_state,
          bearing,
          latitude: clamped_lat,
        }
      }

      emitStadesterViewStateSync(projection, next_view_state)
      set_proj_view_states((arg0_prev) => ({
        ...arg0_prev,
        [projection]: next_view_state,
      }))
    },
    [projection, set_proj_view_states]
  )

  handle_zoom_in = useCallback(() => {
    if (position_locked_ref.current)
      return
    set_proj_view_states((arg0_prev) => {
      let current = arg0_prev[projection] || {}
      let max_zoom = current.maxZoom ?? 18
      let new_zoom = Math.min(max_zoom, (current.zoom ?? 1) + 0.6)
      let next_vs = {
        ...current,
        zoom: new_zoom,
      }
      emitStadesterViewStateSync(projection, next_vs)
      return {
        ...arg0_prev,
        [projection]: next_vs,
      }
    })
  }, [projection, set_proj_view_states])

  handle_zoom_out = useCallback(() => {
    if (position_locked_ref.current)
      return
    set_proj_view_states((arg0_prev) => {
      let current = arg0_prev[projection] || {}
      let min_zoom = current.minZoom ?? 0
      let new_zoom = Math.max(min_zoom, (current.zoom ?? 1) - 0.6)
      let next_vs = {
        ...current,
        zoom: new_zoom,
      }
      emitStadesterViewStateSync(projection, next_vs)
      return {
        ...arg0_prev,
        [projection]: next_vs,
      }
    })
  }, [projection, set_proj_view_states])

  views = useMemo(() => {
    if (projection === 'Globe') {
      return new SmoothGlobeView({
        controller: position_locked
          ? false
          : {
              doubleClickZoom: false,
              dragMode: 'pan',
              dragPan: true,
              dragRotate: true,
              inertia: true,
              touchRotate: true,
              touchZoom: true,
              type: SmoothGlobeController,
            },
        id: 'globe-view',
        parameters: { cullMode: 'none' },
        resolution: 1,
      })
    }
    if (projection === 'Equirectangular') {
      return new OrbitView({
        controller: position_locked
          ? false
          : {
              doubleClickZoom: false,
              dragMode: 'pan',
              dragPan: true,
              dragRotate: true,
              inertia: true,
              touchRotate: true,
              touchZoom: true,
              type: SmoothOrbitController,
            },
        id: 'equirectangular-view',
        orbitAxis: 'Y',
      })
    }
    if (projection === 'EqualEarth') {
      return new OrbitView({
        controller: position_locked
          ? false
          : {
              doubleClickZoom: false,
              dragMode: 'pan',
              dragPan: true,
              dragRotate: true,
              inertia: true,
              touchRotate: true,
              touchZoom: true,
              type: SmoothOrbitController,
            },
        id: 'equal-earth-view',
        orbitAxis: 'Y',
      })
    }
    return new MapView({
      controller: position_locked
        ? false
        : {
            doubleClickZoom: false,
            dragMode: 'pan',
            dragPan: true,
            dragRotate: true,
            inertia: true,
            touchRotate: true,
            touchZoom: true,
            type: SmoothMapController,
          },
      id: 'map-view',
      repeat: false,
    })
  }, [position_locked, projection])

  camera_tilt = (projection === 'Mercator' || projection === 'Globe')
    ? proj_view_states[projection]?.pitch || 0
    : Math.abs(proj_view_states[projection]?.rotationX || 0)

  effective_view_state = proj_view_states[projection]

  let current_geo_camera = extractCameraLngLat(projection, effective_view_state)
  if (camera_state_ref)
    camera_state_ref.current = current_geo_camera
  if (all_cameras_ref) {
    all_cameras_ref.current = {
      EqualEarth: extractCameraLngLat('EqualEarth', proj_view_states.EqualEarth),
      Equirectangular: extractCameraLngLat('Equirectangular', proj_view_states.Equirectangular),
      Globe: extractCameraLngLat('Globe', proj_view_states.Globe),
      Mercator: extractCameraLngLat('Mercator', proj_view_states.Mercator),
    }
  }

  useEffect(() => {
    latest_map_camera_snapshot = {
      camera: { ...current_geo_camera },
      projection,
    }
    if (map_camera_listeners.size > 0) {
      map_camera_listeners.forEach((arg0_listener) => {
        arg0_listener(latest_map_camera_snapshot)
      })
    }
    if (on_camera_commit_ref.current)
      on_camera_commit_ref.current(current_geo_camera)
  }, [
    current_geo_camera.bearing,
    current_geo_camera.lat,
    current_geo_camera.lng,
    current_geo_camera.pitch,
    current_geo_camera.zoom,
    projection,
  ])

  //Return statement
  return {
    cameraTilt: camera_tilt,
    effectiveViewState: effective_view_state,
    handleDoubleClick: handle_double_click,
    handleResetNorth: handle_reset_north,
    handleResetView: handle_double_click,
    handleToggleTilt: handle_toggle_tilt,
    handleViewStateChange: handle_view_state_change,
    handleZoomIn: handle_zoom_in,
    handleZoomOut: handle_zoom_out,
    isPositionLocked: position_locked,
    projViewStates: proj_view_states,
    setProjViewStates: set_proj_view_states,
    views,
  }
}
