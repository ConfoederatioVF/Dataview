import { Layer, type LayerProps, project32 } from '@deck.gl/core'
import { Buffer } from '@luma.gl/core'
import { Model } from '@luma.gl/engine'
import { projectEqualEarth } from '@framework/geopng/equal_earth.ts'
import type { HollingerIndexArray } from '@framework/hollinger/dvhv_format.ts'
import type { ProjectionType } from '@framework/geopng/types.ts'

export interface HollingerGpuRenderData {
  fill_indices: HollingerIndexArray
  fill_phase_ids: Uint8Array
  fill_positions: Float32Array
  frame_fill_counts?: Int32Array[]
  frame_fill_offsets?: Int32Array[]
  frame_stroke_counts?: Int32Array[]
  frame_stroke_offsets?: Int32Array[]
  frame_years?: Int32Array
  id_token: number
  is_timeline_pool: boolean
  lod_idx: number
  snap_year: number
  stroke_indices: HollingerIndexArray
  stroke_phase_ids: Uint8Array
  stroke_positions: Float32Array
}

export interface HollingerLandSurfaceLayerProps extends LayerProps {
  frameIndex?: number
  glacierFillColor?: [number, number, number, number]
  glacierStrokeColor?: [number, number, number, number]
  landFillColor?: [number, number, number, number]
  landStrokeColor?: [number, number, number, number]
  meshData?: HollingerGpuRenderData | null
  oceanColor?: [number, number, number, number]
  projection?: ProjectionType
}

let hollinger_uniforms_module: any = {
  fs: '',
  name: 'hollinger',
  uniformTypes: {
    glacierColor: 'vec4<f32>',
    landColor: 'vec4<f32>',
    maskParams: 'vec4<f32>',
  },
  vs: `\
layout(std140) uniform hollingerUniforms {
  vec4 glacierColor;
  vec4 landColor;
  vec4 maskParams;
} hollinger;
`,
}

let HOLLINGER_VS = `\
#version 300 es
#define SHADER_NAME hollinger-land-surface-vs

in vec2 positions;
in float phaseId;

out vec4 vColor;
out float vGlobeDot;

void main(void) {
  bool isMaskPass = hollinger.maskParams.x > 0.5;
  bool isOceanPass = hollinger.maskParams.y > 0.5;
  vColor = isMaskPass ? vec4(1.0) : ((phaseId > 0.002) ? hollinger.glacierColor : hollinger.landColor);
  if (!isMaskPass && vColor.a <= 0.001) {
    vGlobeDot = -1.0;
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  vec2 p = positions;
  //Clamp polar latitude in Web Mercator (PROJECTION_MODE 1 & 4) so Antarctica does not explode at -90 deg
  if (project.projectionMode == 1 || project.projectionMode == 4) {
    p.y = clamp(p.y, -85.0511, 85.0511);
  }

  vec3 pos3 = vec3(p, 0.0);
  geometry.worldPosition = pos3;
  gl_Position = project_position_to_clipspace(pos3, vec3(0.0), vec3(0.0), geometry.position);

  if (isMaskPass) {
    gl_Position.z = -0.5 * gl_Position.w;
  } else if (isOceanPass) {
    gl_Position.z = 0.5 * gl_Position.w;
  }

  if (project.projectionMode == 2) {
    float cam_len = length(project.cameraPosition);
    float p_len = length(geometry.position.xyz);
    if (cam_len > 0.001 && p_len > 0.001) {
      vec3 p_norm = geometry.position.xyz / p_len;
      vec3 cam_norm = project.cameraPosition / cam_len;
      float horizon_dot = min(p_len, 256.0) / cam_len;
      vGlobeDot = dot(p_norm, cam_norm) - horizon_dot;
    } else {
      vGlobeDot = 1.0;
    }
  } else {
    vGlobeDot = 1.0;
  }
}
`

let HOLLINGER_FS = `\
#version 300 es
#define SHADER_NAME hollinger-land-surface-fs

#ifdef GL_ES
precision highp float;
#endif

in vec4 vColor;
in float vGlobeDot;

out vec4 fragColor;

void main(void) {
  if (vGlobeDot < -0.005 || vColor.a <= 0.001) {
    discard;
  }
  fragColor = vColor;
}
`

let BUFFER_LAYOUT = [
  { format: 'float32x2', name: 'positions' },
  { format: 'unorm8', name: 'phaseId' },
]

let FLAT_BLEND_PARAMS: any = {
  blend: true,
  blendAlphaDstFactor: 'one-minus-src-alpha',
  blendAlphaOperation: 'add',
  blendAlphaSrcFactor: 'one',
  blendColorDstFactor: 'one-minus-src-alpha',
  blendColorOperation: 'add',
  blendColorSrcFactor: 'src-alpha',
  depthCompare: 'always',
  depthWriteEnabled: false,
}

let MASK_DEPTH_PARAMS: any = {
  blend: false,
  depthCompare: 'less-equal',
  depthWriteEnabled: true,
}

let OCEAN_DEPTH_PARAMS: any = {
  ...FLAT_BLEND_PARAMS,
  depthCompare: 'less',
  depthWriteEnabled: false,
}

let OCEAN_MESH_CACHE: Partial<Record<ProjectionType, { indices: Uint16Array; phase_ids: Uint8Array; positions: Float32Array }>> = {}

let default_props: any = {
  frameIndex: 0,
  glacierFillColor: { compare: true, type: 'array', value: [255, 255, 225, 255] },
  glacierStrokeColor: { compare: true, type: 'array', value: [20, 32, 42, 165] },
  landFillColor: { compare: true, type: 'array', value: [174, 255, 176, 255] },
  landStrokeColor: { compare: true, type: 'array', value: [20, 32, 42, 165] },
  meshData: { compare: false, type: 'object', value: null },
  oceanColor: { compare: true, type: 'array', value: [37, 47, 84, 128] },
  pickable: false,
  projection: 'Mercator',
}


/**
 * Builds and caches an ultra-lean `Uint16Array` indexed ocean mesh per projection:
 * 6 verts for Mercator/Equirectangular, 216 verts for EqualEarth oval, and 6,912 verts (7.5 deg sphere) for Globe.
 *
 * @param {ProjectionType} arg0_projection
 *
 * @returns {{ indices: Uint16Array; phase_ids: Uint8Array; positions: Float32Array }}
 */
function getOceanMeshForProjection (
  arg0_projection: ProjectionType
): { indices: Uint16Array; phase_ids: Uint8Array; positions: Float32Array } {
  //Convert from parameters
  let projection = arg0_projection || 'Mercator'

  //Guard clauses
  let cached = OCEAN_MESH_CACHE[projection]
  if (cached)
    return cached

  //Function body
  let built: { indices: Uint16Array; phase_ids: Uint8Array; positions: Float32Array }

  if (projection === 'EqualEarth') {
    let bands = 36
    let pos = new Float32Array((bands + 1)*2*2)
    let phase = new Uint8Array((bands + 1)*2)
    let idx = new Uint16Array(bands*6)
    let idx_cur = 0
    for (let i = 0; i <= bands; i++) {
      let lat = -90 + (i/bands)*180
      let left = projectEqualEarth(-180, lat)
      let right = projectEqualEarth(180, lat)
      let v = i*2
      pos[v*2] = left[0]
      pos[v*2 + 1] = left[1]
      pos[(v + 1)*2] = right[0]
      pos[(v + 1)*2 + 1] = right[1]
      if (i > 0) {
        let prev = (i - 1)*2
        idx[idx_cur++] = prev
        idx[idx_cur++] = prev + 1
        idx[idx_cur++] = v + 1
        idx[idx_cur++] = prev
        idx[idx_cur++] = v + 1
        idx[idx_cur++] = v
      }
    }
    built = { indices: idx, phase_ids: phase, positions: pos }
  } else if (projection === 'Globe') {
    //7.5-degree sphere grid matching landmass Globe refinement: 48x24 quads = 2,304 tris (6,912 verts)
    let cols = 48
    let rows = 24
    let vc = (cols + 1)*(rows + 1)
    let pos = new Float32Array(vc*2)
    let phase = new Uint8Array(vc)
    let idx = new Uint16Array(cols*rows*6)
    let v_cur = 0
    for (let r = 0; r <= rows; r++) {
      let lat = -90 + (r/rows)*180
      for (let c = 0; c <= cols; c++) {
        let lng = -180 + (c/cols)*360
        pos[v_cur*2] = lng
        pos[v_cur*2 + 1] = lat
        v_cur++
      }
    }
    let idx_cur = 0
    let stride = cols + 1
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        let a = r*stride + c
        let b = a + 1
        let d = (r + 1)*stride + c
        let e = d + 1
        idx[idx_cur++] = a
        idx[idx_cur++] = b
        idx[idx_cur++] = e
        idx[idx_cur++] = a
        idx[idx_cur++] = e
        idx[idx_cur++] = d
      }
    }
    built = { indices: idx, phase_ids: phase, positions: pos }
  } else {
    let max_lat = projection === 'Mercator' ? 85.0511 : 90
    built = {
      indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
      phase_ids: new Uint8Array(4),
      positions: new Float32Array([-180, -max_lat, 180, -max_lat, 180, max_lat, -180, max_lat]),
    }
  }

  OCEAN_MESH_CACHE[projection] = built

  //Return statement
  return built
}


/**
 * Converts a `[r, g, b, a]` byte tuple (`0..255`) into a normalised GPU `vec4` (`0..1`).
 *
 * @param {[number, number, number, number] | undefined} arg0_rgba
 * @param {[number, number, number, number]} arg1_fallback
 *
 * @returns {[number, number, number, number]}
 */
function normaliseColorVec4 (
  arg0_rgba: [number, number, number, number] | undefined,
  arg1_fallback: [number, number, number, number]
): [number, number, number, number] {
  //Convert from parameters
  let c = (arg0_rgba && arg0_rgba.length >= 4) ? arg0_rgba : arg1_fallback

  //Return statement
  return [c[0]/255, c[1]/255, c[2]/255, c[3]/255]
}


/**
 * Bare-metal WebGL2 Deck.gl layer for pre-triangulated Hollinger Land Surface binary meshes
 * and unified-buffer `WEBGL_multi_draw` GPU timeline pools.
 *
 * Uploads vertex and index buffers ONCE per mesh or multi-decade timeline pool (auto-compacting
 * to `Uint16Array` whenever `vert_count <= 65535`) and switches timeline keyframes with ZERO
 * GPU buffer uploads, ZERO main-thread geometry rebuilds, and O(1) GPU colour/category filtering.
 */
export class HollingerLandSurfaceLayer extends Layer<HollingerLandSurfaceLayerProps> {
  static defaultProps = default_props
  static layerName = 'HollingerLandSurfaceLayer'

  /**
   * Returns compiled WebGL2 shaders paired with Deck.gl `project32` and phase colour uniforms.
   *
   * @returns {any}
   */
  getShaders (): any {
    //Return statement
    return super.getShaders({
      fs: HOLLINGER_FS,
      modules: [project32, hollinger_uniforms_module],
      vs: HOLLINGER_VS,
    })
  }

  /**
   * Initialises persistent ocean, fill, and coastline stroke WebGL2 models plus optional `WEBGL_multi_draw`.
   *
   * @returns {void}
   */
  initializeState (): void {
    //Declare local instance variables
    let device = this.context.device as any
    let gl = device.gl as WebGL2RenderingContext | undefined
    let multi_draw_ext = gl ? gl.getExtension('WEBGL_multi_draw') : null
    let projection = (this.props as HollingerLandSurfaceLayerProps).projection || 'Mercator'
    let shaders = this.getShaders()

    //Function body
    let ocean_mesh = getOceanMeshForProjection(projection)
    let ocean_pos_buf = device.createBuffer({
      data: ocean_mesh.positions,
      usage: Buffer.VERTEX,
    })
    let ocean_phase_buf = device.createBuffer({
      data: ocean_mesh.phase_ids,
      usage: Buffer.VERTEX,
    })
    let ocean_idx_buf = device.createBuffer({
      data: ocean_mesh.indices,
      indexType: 'uint16',
      usage: Buffer.INDEX,
    })
    let ocean_model = new Model(device, {
      ...shaders,
      attributes: {
        phaseId: ocean_phase_buf,
        positions: ocean_pos_buf,
      },
      bufferLayout: BUFFER_LAYOUT as any,
      id: `${this.props.id}-ocean`,
      indexBuffer: ocean_idx_buf,
      isIndexed: true,
      parameters: OCEAN_DEPTH_PARAMS,
      topology: 'triangle-list',
      vertexCount: ocean_mesh.indices.length,
    })
    ocean_model.setIndexCount(ocean_mesh.indices.length)

    let mask_model = new Model(device, {
      ...shaders,
      bufferLayout: BUFFER_LAYOUT as any,
      id: `${this.props.id}-mask`,
      isIndexed: true,
      parameters: MASK_DEPTH_PARAMS,
      topology: 'triangle-list',
    })
    let fill_model = new Model(device, {
      ...shaders,
      bufferLayout: BUFFER_LAYOUT as any,
      id: `${this.props.id}-fill`,
      isIndexed: true,
      parameters: FLAT_BLEND_PARAMS,
      topology: 'triangle-list',
    })
    let stroke_model = new Model(device, {
      ...shaders,
      bufferLayout: BUFFER_LAYOUT as any,
      id: `${this.props.id}-stroke`,
      isIndexed: true,
      parameters: FLAT_BLEND_PARAMS,
      topology: 'line-list',
    })

    this.setState({
      fillIdxBuf: null as any,
      fillIdxCount: 0,
      fillIdxGlType: 5125, // GL_UNSIGNED_INT
      fillModel: fill_model,
      fillPhaseBuf: null as any,
      fillPosBuf: null as any,
      lastFrameIdx: -1,
      lastMeshToken: -1,
      maskModel: mask_model,
      models: [ocean_model, mask_model, fill_model, stroke_model],
      multiDrawExt: multi_draw_ext,
      oceanIdxBuf: ocean_idx_buf,
      oceanIdxCount: ocean_mesh.indices.length,
      oceanModel: ocean_model,
      oceanPhaseBuf: ocean_phase_buf,
      oceanPosBuf: ocean_pos_buf,
      strokeIdxBuf: null as any,
      strokeIdxCount: 0,
      strokeIdxGlType: 5125,
      strokeModel: stroke_model,
      strokePhaseBuf: null as any,
      strokePosBuf: null as any,
    })
  }

  /**
   * Releases all owned landmass/glacier GPU vertex and index buffers cleanly to prevent VRAM leaks.
   *
   * @returns {void}
   */
  _destroyGeometryBuffers (): void {
    //Declare local instance variables
    let st = this.state as any

    //Guard clauses
    if (!st)
      return

    //Function body
    let destroyBuf = (arg0_key: string) => {
      if (st[arg0_key]) {
        st[arg0_key].destroy()
        st[arg0_key] = null
      }
    }
    destroyBuf('fillPosBuf')
    destroyBuf('fillPhaseBuf')
    destroyBuf('fillIdxBuf')
    destroyBuf('strokePosBuf')
    destroyBuf('strokePhaseBuf')
    destroyBuf('strokeIdxBuf')

    st.fillIdxCount = 0
    st.strokeIdxCount = 0
    st.lastFrameIdx = -1
  }

  /**
   * Uploads shared vertex buffers and the unified index buffer ONLY when `meshData.id_token` changes;
   * timeline `frameIndex` ticks perform ZERO GPU buffer uploads and simply trigger a redraw.
   *
   * @param {any} arg0_params
   *
   * @returns {void}
   */
  updateState (arg0_params: any): void {
    //Convert from parameters
    let props = arg0_params.props as HollingerLandSurfaceLayerProps

    //Function body
    super.updateState(arg0_params)

    let device = this.context.device
    let mesh = props.meshData
    let st = this.state as any

    if (!mesh) {
      if (st.lastMeshToken !== -1) {
        this._destroyGeometryBuffers()
        st.lastMeshToken = -1
        this.setNeedsRedraw()
      }
      return
    }

    if (mesh.id_token !== st.lastMeshToken) {
      this._destroyGeometryBuffers()
      st.lastMeshToken = mesh.id_token

      if (mesh.fill_positions.length >= 6 && mesh.fill_phase_ids.length > 0 && mesh.fill_indices.length >= 3) {
        let f_u16 = mesh.fill_indices instanceof Uint16Array
        st.fillPosBuf = device.createBuffer({
          data: mesh.fill_positions,
          usage: Buffer.VERTEX,
        })
        st.fillPhaseBuf = device.createBuffer({
          data: mesh.fill_phase_ids,
          usage: Buffer.VERTEX,
        })
        st.fillIdxBuf = device.createBuffer({
          data: mesh.fill_indices,
          indexType: f_u16 ? 'uint16' : 'uint32',
          usage: Buffer.INDEX,
        })
        st.fillIdxGlType = f_u16 ? 5123 : 5125 // GL_UNSIGNED_SHORT : GL_UNSIGNED_INT
        st.fillIdxCount = mesh.fill_indices.length
        st.fillModel.setAttributes({
          phaseId: st.fillPhaseBuf,
          positions: st.fillPosBuf,
        })
        st.fillModel.setIndexBuffer(st.fillIdxBuf)
        st.fillModel.setIndexCount(mesh.fill_indices.length)
        st.fillModel.setVertexCount(mesh.fill_indices.length)
        if (st.maskModel) {
          st.maskModel.setAttributes({
            phaseId: st.fillPhaseBuf,
            positions: st.fillPosBuf,
          })
          st.maskModel.setIndexBuffer(st.fillIdxBuf)
          st.maskModel.setIndexCount(mesh.fill_indices.length)
          st.maskModel.setVertexCount(mesh.fill_indices.length)
        }
      }

      if (mesh.stroke_positions.length >= 4 && mesh.stroke_phase_ids.length > 0 && mesh.stroke_indices.length >= 2) {
        let s_u16 = mesh.stroke_indices instanceof Uint16Array
        st.strokePosBuf = device.createBuffer({
          data: mesh.stroke_positions,
          usage: Buffer.VERTEX,
        })
        st.strokePhaseBuf = device.createBuffer({
          data: mesh.stroke_phase_ids,
          usage: Buffer.VERTEX,
        })
        st.strokeIdxBuf = device.createBuffer({
          data: mesh.stroke_indices,
          indexType: s_u16 ? 'uint16' : 'uint32',
          usage: Buffer.INDEX,
        })
        st.strokeIdxGlType = s_u16 ? 5123 : 5125
        st.strokeIdxCount = mesh.stroke_indices.length
        st.strokeModel.setAttributes({
          phaseId: st.strokePhaseBuf,
          positions: st.strokePosBuf,
        })
        st.strokeModel.setIndexBuffer(st.strokeIdxBuf)
        st.strokeModel.setIndexCount(mesh.stroke_indices.length)
        st.strokeModel.setVertexCount(mesh.stroke_indices.length)
      }

      st.lastFrameIdx = -1
      this.setNeedsRedraw()
    }

    if (mesh.is_timeline_pool) {
      let nf = mesh.frame_fill_counts ? mesh.frame_fill_counts.length : 0
      let target_idx = nf > 0 ? Math.max(0, Math.min(nf - 1, Math.floor(props.frameIndex || 0))) : 0
      if (target_idx !== st.lastFrameIdx) {
        st.lastFrameIdx = target_idx
        this.setNeedsRedraw()
      }
    }
  }

  /**
   * Draws a multi-span timeline model using official `model.draw()` for span 0 (syncing pipeline,
   * uniforms, and bindings) followed by a single `WEBGL_multi_draw` call for spans `1..N-1`
   * (falling back to sequential `model.draw()` spans if `WEBGL_multi_draw` is unavailable).
   *
   * @param {any} arg0_model
   * @param {any} arg1_render_pass
   * @param {Int32Array} arg2_counts
   * @param {Int32Array} arg3_offsets
   * @param {number} arg4_gl_mode
   * @param {number} arg5_gl_idx_type
   *
   * @returns {void}
   */
  _drawTimelineSpans (
    arg0_model: any,
    arg1_render_pass: any,
    arg2_counts: Int32Array | undefined,
    arg3_offsets: Int32Array | undefined,
    arg4_gl_mode: number,
    arg5_gl_idx_type: number
  ): void {
    //Convert from parameters
    let counts = arg2_counts
    let gl_idx_type = arg5_gl_idx_type
    let gl_mode = arg4_gl_mode
    let model = arg0_model
    let offsets = arg3_offsets
    let render_pass = arg1_render_pass

    //Guard clauses
    if (!counts || !offsets || counts.length === 0)
      return

    //Function body
    //Draw span 0 through luma.gl Model.draw() so UBOs, bindings, shader link, and GL state are 100% synced
    model.setIndexCount(counts[0])
    model.setVertexCount(counts[0])
    model.firstVertex = offsets[0]
    let ok = model.draw(render_pass)
    if (!ok || counts.length === 1) {
      model.firstVertex = 0
      return
    }

    let st = this.state as any
    let device = this.context.device as any
    let gl = device?.gl as WebGL2RenderingContext | undefined

    if (st.multiDrawExt && gl && model.pipeline?.handle && model.vertexArray) {
      gl.useProgram(model.pipeline.handle)
      model.vertexArray.bindBeforeRender(render_pass)
      st.multiDrawExt.multiDrawElementsWEBGL(
        gl_mode,
        counts,
        1,
        gl_idx_type,
        offsets,
        1,
        counts.length - 1
      )
      model.vertexArray.unbindAfterRender(render_pass)
    } else {
      for (let i = 1; i < counts.length; i++) {
        model.setIndexCount(counts[i])
        model.setVertexCount(counts[i])
        model.firstVertex = offsets[i]
        model.draw(render_pass)
      }
    }
    model.firstVertex = 0
  }

  /**
   * Executes bare-metal indexed WebGL2 draw calls for ocean base, fills, and coastline strokes.
   *
   * @returns {void}
   */
  draw (): void {
    //Declare local instance variables
    let device = this.context.device as any
    let gl = device?.gl as WebGL2RenderingContext | undefined
    let props = this.props as HollingerLandSurfaceLayerProps
    let mesh = props.meshData
    let render_pass = this.context.renderPass
    let st = this.state as any

    //Guard clauses
    if (!st)
      return

    let is_pool = Boolean(mesh && mesh.is_timeline_pool && mesh.frame_fill_counts && mesh.frame_fill_offsets)
    let frame_idx = (is_pool && mesh)
      ? Math.max(0, Math.min(mesh.frame_fill_counts!.length - 1, Math.floor(props.frameIndex || 0)))
      : 0

    //Function body
    //1. Ocean Base (depth-masked against land & glacier geometry so Landward Opacity < 100% never bleeds ocean tint through continents)
    if (st.oceanModel && st.oceanIdxCount >= 3) {
      let ocean_vec = normaliseColorVec4(props.oceanColor, [37, 47, 84, 128])
      if (ocean_vec[3] > 0.001) {
        let has_land_mask = Boolean(gl && mesh && st.maskModel && st.fillPosBuf && st.fillIdxCount >= 3)
        if (has_land_mask && gl) {
          gl.depthMask(true)
          gl.clearDepth(1.0)
          gl.clear(gl.DEPTH_BUFFER_BIT)
          gl.colorMask(false, false, false, false)
          try {
            st.maskModel.setParameters(MASK_DEPTH_PARAMS)
            st.maskModel.shaderInputs.setProps({
              hollinger: {
                glacierColor: [1, 1, 1, 1],
                landColor: [1, 1, 1, 1],
                maskParams: [1, 0, 0, 0],
              },
            })
            if (is_pool && mesh) {
              this._drawTimelineSpans(
                st.maskModel,
                render_pass,
                mesh.frame_fill_counts![frame_idx],
                mesh.frame_fill_offsets![frame_idx],
                4, // GL_TRIANGLES
                st.fillIdxGlType
              )
            } else {
              st.maskModel.setIndexCount(st.fillIdxCount)
              st.maskModel.setVertexCount(st.fillIdxCount)
              st.maskModel.firstVertex = 0
              st.maskModel.draw(render_pass)
            }
          } finally {
            gl.colorMask(true, true, true, true)
          }
        } else if (gl) {
          gl.depthMask(true)
          gl.clearDepth(1.0)
          gl.clear(gl.DEPTH_BUFFER_BIT)
        }

        st.oceanModel.setParameters(OCEAN_DEPTH_PARAMS)
        st.oceanModel.shaderInputs.setProps({
          hollinger: {
            glacierColor: ocean_vec,
            landColor: ocean_vec,
            maskParams: [0, 1, 0, 0],
          },
        })
        st.oceanModel.draw(render_pass)

        if (gl) {
          gl.depthMask(true)
          gl.clearDepth(1.0)
          gl.clear(gl.DEPTH_BUFFER_BIT)
          gl.depthMask(false)
        }
      }
    }

    if (!mesh)
      return

    //2. Land & Glacier Fills
    let land_fill = normaliseColorVec4(props.landFillColor, [174, 255, 176, 255])
    let glacier_fill = normaliseColorVec4(props.glacierFillColor, [255, 255, 225, 255])
    if ((land_fill[3] > 0.001 || glacier_fill[3] > 0.001) && st.fillPosBuf && st.fillIdxCount >= 3) {
      st.fillModel.setParameters(FLAT_BLEND_PARAMS)
      st.fillModel.shaderInputs.setProps({
        hollinger: {
          glacierColor: glacier_fill,
          landColor: land_fill,
          maskParams: [0, 0, 0, 0],
        },
      })
      if (is_pool) {
        this._drawTimelineSpans(
          st.fillModel,
          render_pass,
          mesh.frame_fill_counts![frame_idx],
          mesh.frame_fill_offsets![frame_idx],
          4, // GL_TRIANGLES
          st.fillIdxGlType
        )
      } else {
        st.fillModel.setIndexCount(st.fillIdxCount)
        st.fillModel.setVertexCount(st.fillIdxCount)
        st.fillModel.firstVertex = 0
        st.fillModel.draw(render_pass)
      }
    }

    //3. Coastline & Glacier Strokes
    let land_stroke = normaliseColorVec4(props.landStrokeColor, [20, 32, 42, 165])
    let glacier_stroke = normaliseColorVec4(props.glacierStrokeColor, [20, 32, 42, 165])
    if ((land_stroke[3] > 0.001 || glacier_stroke[3] > 0.001) && st.strokePosBuf && st.strokeIdxCount >= 2) {
      st.strokeModel.setParameters(FLAT_BLEND_PARAMS)
      st.strokeModel.shaderInputs.setProps({
        hollinger: {
          glacierColor: glacier_stroke,
          landColor: land_stroke,
          maskParams: [0, 0, 0, 0],
        },
      })
      if (is_pool && mesh.frame_stroke_counts && mesh.frame_stroke_offsets) {
        this._drawTimelineSpans(
          st.strokeModel,
          render_pass,
          mesh.frame_stroke_counts[frame_idx],
          mesh.frame_stroke_offsets[frame_idx],
          1, // GL_LINES
          st.strokeIdxGlType
        )
      } else {
        st.strokeModel.setIndexCount(st.strokeIdxCount)
        st.strokeModel.setVertexCount(st.strokeIdxCount)
        st.strokeModel.firstVertex = 0
        st.strokeModel.draw(render_pass)
      }
    }
  }

  /**
   * Cleans up all owned ocean and landmass GPU vertex/index buffers and models on unmount.
   *
   * @param {any} arg0_context
   *
   * @returns {void}
   */
  finalizeState (arg0_context: any): void {
    //Declare local instance variables
    let st = this.state as any

    //Function body
    this._destroyGeometryBuffers()
    if (st) {
      if (st.oceanPosBuf) st.oceanPosBuf.destroy()
      if (st.oceanPhaseBuf) st.oceanPhaseBuf.destroy()
      if (st.oceanIdxBuf) st.oceanIdxBuf.destroy()
    }
    super.finalizeState(arg0_context)
  }
}

export default HollingerLandSurfaceLayer
