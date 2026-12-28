import { PathStyleExtension } from '@deck.gl/extensions'
import { PathLayer } from '@deck.gl/layers'
import type { DvtlGpuTimelinePool } from '@framework/atlas/dvsb_timeline_format.ts'
import { projectEqualEarth } from '@framework/geopng/equal_earth.ts'
import type { ProjectionType } from '@framework/geopng/types.ts'
import { GlobeAntipodeCullExtension } from './layers/GlobeAntipodeCullExtension'
import { SafeSolidPolygonLayer } from './layers/SafeSolidPolygonLayer'
import { TimelineBitmaskCullExtension } from './layers/TimelineBitmaskCullExtension'
import {
  GLOBE_BORDER_GRID_STEP_DEG,
  subdivideBinaryPathsForGlobe,
  subdivideBinaryTrianglesForGlobe,
} from './globe_geometry_subdivision.ts'

let GLOBE_CULL_EXT = new GlobeAntipodeCullExtension({ cullThreshold: -0.005 })
let DASH_PATH_EXT = new PathStyleExtension({ dash: true })
let TIMELINE_BITMASK_EXT = new TimelineBitmaskCullExtension()
let EXT_TIMELINE: any[] = [TIMELINE_BITMASK_EXT]
let EXT_GLOBE_TIMELINE: any[] = [GLOBE_CULL_EXT, TIMELINE_BITMASK_EXT]
let EXT_DASH_TIMELINE: any[] = [DASH_PATH_EXT, TIMELINE_BITMASK_EXT]
let EXT_GLOBE_DASH_TIMELINE: any[] = [GLOBE_CULL_EXT, DASH_PATH_EXT, TIMELINE_BITMASK_EXT]

let cached_gpu_pool_fill_map: WeakMap<DvtlGpuTimelinePool, Map<string, any>> = new WeakMap()
let cached_gpu_pool_stroke_map: WeakMap<DvtlGpuTimelinePool, Map<string, any>> = new WeakMap()
let standby_gpu_pool_by_key: Map<string, DvtlGpuTimelinePool> = new Map()

/**
 * Stores a `DvtlGpuTimelinePool` in a bounded standby registry so `-tl` Deck.gl layers remain mounted
 * (`visible: false`) while paused on sub-annual dates and resume playback with zero GPU re-uploads.
 *
 * @param {string} arg0_key
 * @param {DvtlGpuTimelinePool} arg1_pool
 *
 * @returns {void}
 */
export function setStandbyGpuTimelinePool (arg0_key: string, arg1_pool: DvtlGpuTimelinePool): void {
  //Convert from parameters
  let key = arg0_key
  let pool = arg1_pool

  //Function body
  if (standby_gpu_pool_by_key.has(key))
    standby_gpu_pool_by_key.delete(key)
  for (; standby_gpu_pool_by_key.size >= 2;) {
    let oldest = standby_gpu_pool_by_key.keys().next().value
    if (oldest !== undefined)
      standby_gpu_pool_by_key.delete(oldest)
    else
      break
  }
  standby_gpu_pool_by_key.set(key, pool)
}

/**
 * Looks up a cached standby `DvtlGpuTimelinePool` for a `(dataset, zoom_tag)` key.
 *
 * @param {string} arg0_key
 *
 * @returns {DvtlGpuTimelinePool | null}
 */
export function getStandbyGpuTimelinePool (arg0_key: string): DvtlGpuTimelinePool | null {
  //Convert from parameters
  let key = arg0_key

  //Return statement
  return standby_gpu_pool_by_key.get(key) || null
}

/**
 * Clears all standby GPU timeline pool references (called on hot-reload / cache clear).
 *
 * @returns {void}
 */
export function clearStandbyGpuTimelinePools (): void {
  //Function body
  standby_gpu_pool_by_key.clear()
}

/**
 * Resolves cached immutable binary PathLayer `data` object for a GPU-resident deduplicated timeline pool
 * (ADM0 or ADM1–ADM3 subadmin stroke pool).
 *
 * @param {DvtlGpuTimelinePool} arg0_pool
 * @param {ProjectionType} arg1_projection
 * @param {number} [arg2_tier_idx=0]
 *
 * @returns {any}
 */
export function getGpuPoolStrokeData (
  arg0_pool: DvtlGpuTimelinePool,
  arg1_projection: ProjectionType,
  arg2_tier_idx: number = 0
): any {
  //Convert from parameters
  let pool = arg0_pool
  let projection = arg1_projection
  let tier_idx = arg2_tier_idx

  //Declare local instance variables
  let is_equal_earth = projection === 'EqualEarth'
  let is_globe = projection === 'Globe'
  let key = `${tier_idx}:${is_equal_earth ? 'ee' : (is_globe ? 'gl' : 'll')}`
  let map = cached_gpu_pool_stroke_map.get(pool)
  let src_tier = tier_idx === 0 ? pool : (pool.tier_stroke_pools?.[tier_idx] || null)

  //Guard clauses
  if (!src_tier || src_tier.stroke_ring_count === 0)
    return null

  //Function body
  if (!map) {
    map = new Map()
    cached_gpu_pool_stroke_map.set(pool, map)
  }
  let hit = map.get(key)
  if (hit)
    return hit

  let frame_masks = src_tier.stroke_frame_masks
  let length = src_tier.stroke_ring_count
  let pos: Float32Array
  let start_indices = src_tier.stroke_start_indices
  if (is_equal_earth) {
    if (!src_tier.equal_earth_stroke_positions) {
      let src = src_tier.stroke_positions
      let out = new Float32Array(src.length)
      for (let i = 0; i < src.length; i += 2) {
        let pr = projectEqualEarth(src[i], src[i + 1])
        out[i] = pr[0]
        out[i + 1] = pr[1]
      }
      src_tier.equal_earth_stroke_positions = out
    }
    pos = src_tier.equal_earth_stroke_positions
  } else if (is_globe) {
    let sub = subdivideBinaryPathsForGlobe({
      frame_masks: src_tier.stroke_frame_masks,
      length: src_tier.stroke_ring_count,
      positions: src_tier.stroke_positions,
      start_indices: src_tier.stroke_start_indices,
      step_deg: GLOBE_BORDER_GRID_STEP_DEG,
    })
    frame_masks = sub.frame_masks || src_tier.stroke_frame_masks
    length = sub.length
    pos = sub.positions
    start_indices = sub.start_indices
  } else {
    pos = src_tier.stroke_positions
  }

  let built = {
    attributes: {
      getPath: { size: 2, value: pos },
      timelineFrameMask: { size: 4, value: frame_masks },
    },
    length,
    startIndices: start_indices,
  }
  map.set(key, built)

  //Return statement
  return built
}

/**
 * Resolves cached immutable SafeSolidPolygonLayer `data` object for a GPU-resident deduplicated timeline pool.
 *
 * @param {DvtlGpuTimelinePool} arg0_pool
 * @param {ProjectionType} arg1_projection
 *
 * @returns {any}
 */
export function getGpuPoolFillData (arg0_pool: DvtlGpuTimelinePool, arg1_projection: ProjectionType): any {
  //Convert from parameters
  let pool = arg0_pool
  let projection = arg1_projection

  //Declare local instance variables
  let is_equal_earth = projection === 'EqualEarth'
  let is_globe = projection === 'Globe'
  let key = is_equal_earth ? 'ee' : (is_globe ? 'gl' : 'll')
  let map = cached_gpu_pool_fill_map.get(pool)

  //Function body
  if (!map) {
    map = new Map()
    cached_gpu_pool_fill_map.set(pool, map)
  }
  let hit = map.get(key)
  if (hit)
    return hit

  let fill_frame_masks = pool.fill_frame_masks
  let fill_length = pool.fill_poly_count
  let fill_rgba_u8 = pool.fill_rgba_u8
  let fill_start_indices = pool.fill_poly_vert_starts
  let fill_tri_indices = pool.fill_tri_indices
  let pos: Float32Array
  if (is_equal_earth) {
    if (!pool.equal_earth_fill_positions) {
      let src = pool.fill_positions
      let out = new Float32Array(src.length)
      for (let i = 0; i < src.length; i += 2) {
        let pr = projectEqualEarth(src[i], src[i + 1])
        out[i] = pr[0]
        out[i + 1] = pr[1]
      }
      pool.equal_earth_fill_positions = out
    }
    pos = pool.equal_earth_fill_positions
  } else if (is_globe) {
    let sub = subdivideBinaryTrianglesForGlobe({
      fill_rgba_u8: pool.fill_rgba_u8,
      frame_masks: pool.fill_frame_masks,
      indices: pool.fill_tri_indices,
      positions: pool.fill_positions,
      step_deg: GLOBE_BORDER_GRID_STEP_DEG,
    })
    fill_frame_masks = sub.frame_masks || pool.fill_frame_masks
    fill_length = sub.length
    fill_rgba_u8 = sub.fill_rgba_u8
    fill_start_indices = sub.start_indices
    fill_tri_indices = sub.indices
    pos = sub.positions
  } else {
    pos = pool.fill_positions
  }

  let built = {
    attributes: {
      fillColors: { normalized: true, size: 4, value: fill_rgba_u8 },
      getPolygon: { size: 2, value: pos },
      indices: { size: 1, value: fill_tri_indices },
      timelineFrameMask: { size: 4, value: fill_frame_masks },
    },
    length: fill_length,
    startIndices: fill_start_indices,
  }
  map.set(key, built)

  //Return statement
  return built
}

export interface GpuPoolStrokeLayerOptions {
  base_rgba: [number, number, number, number]
  coord_sys: any
  dash: [number, number] | null
  frame_idx: number
  id: string
  is_equal_earth: boolean
  line_alpha: number
  pool: DvtlGpuTimelinePool
  projection: ProjectionType
  stroke_color: string
  tier_idx?: number
  visible: boolean
  width: number
}

/**
 * Resolves opacity-based sub-1px stroke rendering for Deck.gl border layers.
 *
 * Clamps rendered stroke width to at least 1,0 physical pixel (`1 / dpr` CSS px) while scaling
 * stroke alpha linearly by `requested_width / clamped_width` so lines thinner than 1px render
 * smoothly via opacity and hardware MSAA instead of collapsing into broken sub-pixel hairlines.
 *
 * @param {number} arg0_width_css_px
 * @param {number} arg1_alpha_u8
 *
 * @returns {{ alpha: number; width: number }}
 */
export function resolveSubpixelStrokeStyle (
  arg0_width_css_px: number,
  arg1_alpha_u8: number
): { alpha: number; width: number } {
  //Convert from parameters
  let alpha_u8 = Math.max(0, Math.min(255, Number(arg1_alpha_u8) || 0))
  let width_css = Number(arg0_width_css_px) || 0

  //Guard clauses
  if (width_css <= 0 || alpha_u8 <= 0)
    return { alpha: 0, width: 0 }

  //Declare local instance variables
  let dpr = (typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0)
    ? window.devicePixelRatio
    : 1
  let min_css_width = 1/dpr

  //Function body
  if (width_css < min_css_width) {
    let scaled_alpha = Math.max(1, Math.min(255, Math.round(alpha_u8*(width_css/min_css_width))))
    return { alpha: scaled_alpha, width: min_css_width }
  }

  //Return statement
  return { alpha: Math.round(alpha_u8), width: width_css }
}

/**
 * Creates a GPU-resident deduplicated timeline stroke `PathLayer` backed by `TimelineBitmaskCullExtension`.
 *
 * @param {GpuPoolStrokeLayerOptions} arg0_opts
 *
 * @returns {any}
 */
export function createGpuPoolStrokeLayer (arg0_opts: GpuPoolStrokeLayerOptions): any {
  //Convert from parameters
  let o = arg0_opts

  //Declare local instance variables
  let has_dash = Boolean(o.dash && o.dash.length >= 2)
  let pool_exts = o.projection === 'Globe'
    ? (has_dash ? EXT_GLOBE_DASH_TIMELINE : EXT_GLOBE_TIMELINE)
    : (has_dash ? EXT_DASH_TIMELINE : EXT_TIMELINE)
  let pool_stroke_data = getGpuPoolStrokeData(o.pool, o.projection, o.tier_idx ?? 0)
  let resolved_stroke = resolveSubpixelStrokeStyle(o.width, o.line_alpha)
  let use_round_joins = resolved_stroke.width > 2.0

  //Function body
  let props: any = {
    _pathType: 'open',
    autoHighlight: false,
    capRounded: use_round_joins,
    coordinateSystem: o.coord_sys,
    data: pool_stroke_data,
    extensions: pool_exts,
    getColor: [o.base_rgba[0], o.base_rgba[1], o.base_rgba[2], resolved_stroke.alpha],
    getWidth: resolved_stroke.width,
    id: `${o.id}-tl`,
    jointRounded: use_round_joins,
    parameters: { depthTest: false },
    pickable: false,
    timelineFrameIndex: o.frame_idx,
    updateTriggers: {
      getColor: [o.stroke_color, resolved_stroke.alpha],
      getWidth: [resolved_stroke.width],
    },
    visible: o.visible,
    widthMinPixels: resolved_stroke.width,
    widthUnits: 'pixels',
  }
  if (has_dash) {
    props.dashJustified = true
    props.dashUnits = 'pixels'
    props.getDashArray = o.dash
  }

  //Return statement
  return new PathLayer(props)
}

export interface GpuPoolFillLayerOptions {
  coord_sys: any
  fill_opacity: number
  frame_idx: number
  id: string
  is_equal_earth: boolean
  pool: DvtlGpuTimelinePool
  projection: ProjectionType
  visible: boolean
}

/**
 * Creates a GPU-resident deduplicated timeline fill `SafeSolidPolygonLayer` backed by `TimelineBitmaskCullExtension`.
 *
 * @param {GpuPoolFillLayerOptions} arg0_opts
 *
 * @returns {any}
 */
export function createGpuPoolFillLayer (arg0_opts: GpuPoolFillLayerOptions): any {
  //Convert from parameters
  let o = arg0_opts

  //Declare local instance variables
  let pool_fill_data = getGpuPoolFillData(o.pool, o.projection)

  //Return statement
  return new SafeSolidPolygonLayer({
    _normalize: false,
    autoHighlight: false,
    coordinateSystem: o.coord_sys,
    data: pool_fill_data,
    extensions: o.projection === 'Globe' ? EXT_GLOBE_TIMELINE : EXT_TIMELINE,
    filled: true,
    id: `${o.id}-tl`,
    opacity: o.fill_opacity,
    parameters: { depthTest: false },
    pickable: false,
    positionFormat: 'XY',
    timelineFrameIndex: o.frame_idx,
    visible: o.visible,
  } as any)
}
