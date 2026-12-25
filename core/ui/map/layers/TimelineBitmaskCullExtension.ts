import { LayerExtension } from '@deck.gl/core'

export interface TimelineBitmaskCullExtensionProps {
  getTimelineMask?: any
  timelineFrameIndex?: number
}

let ALL_ONES_U32 = new Uint32Array([0xFFFFFFFF, 0xFFFFFFFF, 0xFFFFFFFF, 0xFFFFFFFF])
let FRAME_MASKS_U32: Uint32Array[] = (() => {
  let table: Uint32Array[] = new Array(128)
  for (let i = 0; i < 128; i++) {
    let arr = new Uint32Array(4)
    let word = i >>> 5
    let bit = i & 31
    arr[word] = (1 << bit) >>> 0
    table[i] = arr
  }
  return table
})()

let uniform_block_glsl = /* glsl */ `
layout(std140) uniform timelineBitmaskUniforms {
  highp uvec4 activeFrameMask;
  highp int enabled;
} timelineBitmask;
`

let timeline_bitmask_module: any = {
  fs: `
in float timelineBitmask_visible;
`,
  getUniforms: (arg0_opts?: any) => {
    let opts = arg0_opts
    if (!opts)
      return {}
    return {
      activeFrameMask: opts.activeFrameMask || ALL_ONES_U32,
      enabled: opts.enabled ? 1 : 0,
    }
  },
  inject: {
    'fs:DECKGL_FILTER_COLOR': /* glsl */ `
      if (timelineBitmask_visible < 0.5) {
        discard;
      }
    `,
    'vs:#main-end': /* glsl */ `
      if (timelineBitmask_visible < 0.5) {
        gl_Position = vec4(0.0);
      }
    `,
    'vs:#main-start': /* glsl */ `
      timelineBitmask_visible = 1.0;
      if (timelineBitmask.enabled != 0) {
        uvec4 tl_hit = timelineFrameMask & timelineBitmask.activeFrameMask;
        if ((tl_hit.x | tl_hit.y | tl_hit.z | tl_hit.w) == 0u) {
          timelineBitmask_visible = 0.0;
        }
      }
    `,
  },
  name: 'timelineBitmask',
  uniformTypes: {
    activeFrameMask: 'vec4<u32>',
    enabled: 'i32',
  },
  vs: `
${uniform_block_glsl}
in highp uvec4 timelineFrameMask;
out float timelineBitmask_visible;
`,
}

let default_props = {
  getTimelineMask: { type: 'accessor', value: [0xFFFFFFFF, 0xFFFFFFFF, 0xFFFFFFFF, 0xFFFFFFFF] },
  timelineFrameIndex: -1,
}

/**
 * Deck.gl LayerExtension enabling zero-upload GPU-resident timeline playback for up to 128 frames.
 * Every unique geometry in a deduplicated timeline window is uploaded once with a 128-bit `uvec4`
 * visibility bitmask; switching timeline years updates only a 16-byte uniform with zero buffer uploads.
 */
export class TimelineBitmaskCullExtension extends LayerExtension<TimelineBitmaskCullExtensionProps> {
  static defaultProps = default_props as any
  static extensionName = 'TimelineBitmaskCullExtension'

  /**
   * Synchronises the 16-byte active frame bitmask uniform and forces a Deck.gl redraw whenever
   * `timelineFrameIndex` changes — essential when no other layer (e.g. Cities) is mutating buffers.
   *
   * @param {any} arg0_params
   *
   * @returns {void}
   */
  updateState (arg0_params: any): void {
    //Convert from parameters
    let change_flags = arg0_params?.changeFlags
    let old_props = arg0_params?.oldProps
    let props = arg0_params?.props

    //Guard clauses
    if (
      !props ||
      (
        old_props &&
        props.timelineFrameIndex === old_props.timelineFrameIndex &&
        props.visible === old_props.visible &&
        !change_flags?.dataChanged
      )
    )
      return

    //Declare local instance variables
    let frame_idx = props.timelineFrameIndex
    let is_enabled = (typeof frame_idx === 'number' && frame_idx >= 0 && frame_idx < 128)
    let mask = is_enabled ? FRAME_MASKS_U32[frame_idx] : ALL_ONES_U32

    //Function body
    ;(this as any).setShaderModuleProps({
      timelineBitmask: {
        activeFrameMask: mask,
        enabled: is_enabled,
      },
    })
    ;(this as any).setNeedsRedraw?.()
  }

  /**
   * Updates the 16-byte active frame bitmask uniform prior to drawing.
   *
   * @returns {void}
   */
  draw (): void {
    //Declare local instance variables
    let frame_idx = (this as any)?.props?.timelineFrameIndex
    let is_enabled = (typeof frame_idx === 'number' && frame_idx >= 0 && frame_idx < 128)
    let mask = is_enabled ? FRAME_MASKS_U32[frame_idx] : ALL_ONES_U32

    //Function body
    ;(this as any).setShaderModuleProps({
      timelineBitmask: {
        activeFrameMask: mask,
        enabled: is_enabled,
      },
    })
  }

  /**
   * Returns the shader module configuration for GPU-side 128-bit timeline visibility culling.
   *
   * @returns {any}
   */
  getShaders (): any {
    //Return statement
    return {
      modules: [timeline_bitmask_module],
    }
  }

  /**
   * Registers the per-vertex/per-instance `timelineFrameMask` `uvec4` attribute on the host layer.
   *
   * @returns {void}
   */
  initializeState (): void {
    //Declare local instance variables
    let attribute_manager = (this as any).getAttributeManager?.()

    //Guard clauses
    if (!attribute_manager)
      return

    //Function body
    attribute_manager.add({
      timelineFrameMask: {
        accessor: 'getTimelineMask',
        size: 4,
        stepMode: 'dynamic',
        type: 'uint32',
      },
    })
  }
}

export default TimelineBitmaskCullExtension
