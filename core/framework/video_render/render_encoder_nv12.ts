/**
 * WebGL2 GPU BT.709 RGBA->NV12 colour-conversion + 2-slot async PBO readback backend.
 *
 * Packs a 3840x2160 RGBA `<canvas>` directly on the RTX GPU into a contiguous
 * `960x3240` `RGBA8` FBO (`12 441 600` bytes = exact `nv12` `3840x2160` layout),
 * deduplicates identical frames via 5-byte `REPEAT` packets, and streams raw `nv12`
 * over a localhost binary WebSocket directly to FFmpeg `h264_nvenc` / `hevc_nvenc`.
 *
 * @module core/framework/video_render/render_encoder_nv12
 */

import {
  RENDER_WS_OP_ACK_DONE,
  RENDER_WS_OP_END_STREAM,
  RENDER_WS_OP_ERROR,
  RENDER_WS_OP_NV12_RAW,
  RENDER_WS_OP_NV12_REPEAT,
  type RenderEncoderSink,
} from './render_driver_types.ts'

export interface Nv12PipeSinkOptions {
  height: number
  width: number
  wsUrl: string
}

let MAX_WS_BUFFERED_BYTES = 48*1024*1024

let VERT_SHADER_SRC = `#version 300 es
precision highp float;
const vec2 POS[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
void main() {
  gl_Position = vec4(POS[gl_VertexID], 0.0, 1.0);
}
`

let FRAG_SHADER_SRC = `#version 300 es
precision highp float;
uniform sampler2D u_tex;
uniform float u_width;
uniform float u_height;
out vec4 out_rgba;

float rgbToY(vec3 c) {
  float y = dot(c, vec3(0.2126, 0.7152, 0.0722));
  return clamp((16.0 + y * 219.0) / 255.0, 0.0, 1.0);
}

vec2 rgbToUV(vec3 c) {
  float u = dot(c, vec3(-0.114572, -0.385428, 0.500000));
  float v = dot(c, vec3(0.500000, -0.454153, -0.045847));
  return clamp(vec2((128.0 + u * 224.0) / 255.0, (128.0 + v * 224.0) / 255.0), 0.0, 1.0);
}

vec3 samplePx(float px, float py) {
  return texture(u_tex, vec2((px + 0.5) / u_width, (py + 0.5) / u_height)).rgb;
}

void main() {
  float tx = floor(gl_FragCoord.x);
  float ty = floor(gl_FragCoord.y);

  if (ty < u_height) {
    float bx = tx * 4.0;
    float y0 = rgbToY(samplePx(bx + 0.0, ty));
    float y1 = rgbToY(samplePx(bx + 1.0, ty));
    float y2 = rgbToY(samplePx(bx + 2.0, ty));
    float y3 = rgbToY(samplePx(bx + 3.0, ty));
    out_rgba = vec4(y0, y1, y2, y3);
  } else {
    float cy = ty - u_height;
    float bx = tx * 4.0;
    float py0 = cy * 2.0;
    float py1 = py0 + 1.0;

    vec3 avg0 = 0.25 * (
      samplePx(bx + 0.0, py0) + samplePx(bx + 1.0, py0) +
      samplePx(bx + 0.0, py1) + samplePx(bx + 1.0, py1)
    );
    vec3 avg1 = 0.25 * (
      samplePx(bx + 2.0, py0) + samplePx(bx + 3.0, py0) +
      samplePx(bx + 2.0, py1) + samplePx(bx + 3.0, py1)
    );
    vec2 uv0 = rgbToUV(avg0);
    vec2 uv1 = rgbToUV(avg1);
    out_rgba = vec4(uv0.x, uv0.y, uv1.x, uv1.y);
  }
}
`


/**
 * Compiles a WebGL2 shader and throws with diagnostic log on failure.
 *
 * @param {WebGL2RenderingContext} arg0_gl
 * @param {number} arg1_type
 * @param {string} arg2_src
 *
 * @returns {WebGLShader}
 */
function compileShader (
  arg0_gl: WebGL2RenderingContext,
  arg1_type: number,
  arg2_src: string
): WebGLShader {
  //Convert from parameters
  let gl = arg0_gl
  let src = arg2_src
  let type = arg1_type

  //Function body
  let shader = gl.createShader(type)
  if (!shader)
    throw new Error('[WebGlNv12EncoderSink] Failed creating WebGL2 shader.')
  gl.shaderSource(shader, src)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    let log = gl.getShaderInfoLog(shader) || 'unknown compile error'
    gl.deleteShader(shader)
    throw new Error(`[WebGlNv12EncoderSink] Shader compile failed: ${log}`)
  }

  //Return statement
  return shader
}


/**
 * WebGL2 NV12 GPU packer + async PBO streamer targeting FFmpeg hardware `h264_nvenc` / `hevc_nvenc`.
 */
export class WebGlNv12EncoderSink implements RenderEncoderSink {
  public readonly backendId = 'webgl-nv12-ffmpeg' as const
  private ack_reject: ((arg0_err: Error) => void) | null = null
  private ack_resolve: (() => void) | null = null
  private closed = false
  private fbo: WebGLFramebuffer | null = null
  private fbo_h: number
  private fbo_tex: WebGLTexture | null = null
  private fbo_w: number
  private gl: WebGL2RenderingContext | null = null
  private gl_canvas: HTMLCanvasElement | null = null
  private has_sent_first_frame = false
  private readonly nv12_byte_length: number
  private readonly options: Nv12PipeSinkOptions
  private packet_buf: Uint8Array<ArrayBuffer>
  private pbo_fences: Array<WebGLSync | null> = [null, null]
  private pbo_frame_indices: number[] = [-1, -1]
  private pbo_ring: Array<WebGLBuffer | null> = [null, null]
  private pbo_slot = 0
  private pending_repeat_count = 0
  private program: WebGLProgram | null = null
  private src_tex: WebGLTexture | null = null
  private stream_error: Error | null = null
  private submitted_frame_count = 0
  private ws: WebSocket | null = null

  constructor (arg0_options: Nv12PipeSinkOptions) {
    //Convert from parameters
    this.options = arg0_options
    this.fbo_w = Math.ceil(arg0_options.width/4)
    this.fbo_h = Math.round((arg0_options.height*3)/2)
    this.nv12_byte_length = this.fbo_w*this.fbo_h*4
    this.packet_buf = new Uint8Array(5 + this.nv12_byte_length)
  }

  /**
   * Initialises the offscreen WebGL2 NV12 packer, double-buffered PBOs, and binary WebSocket.
   *
   * @returns {Promise<void>}
   */
  public async init (): Promise<void> {
    //Function body
    this.gl_canvas = document.createElement('canvas')
    this.gl_canvas.width = 4
    this.gl_canvas.height = 4
    let gl = this.gl_canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      powerPreference: 'high-performance',
      stencil: false,
    })
    if (!gl)
      throw new Error('[WebGlNv12EncoderSink] Failed allocating WebGL2 context.')
    this.gl = gl

    let vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SHADER_SRC)
    let fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SHADER_SRC)
    let prog = gl.createProgram()
    if (!prog)
      throw new Error('[WebGlNv12EncoderSink] Failed creating WebGL2 program.')
    gl.attachShader(prog, vs)
    gl.attachShader(prog, fs)
    gl.linkProgram(prog)
    gl.deleteShader(vs)
    gl.deleteShader(fs)
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS))
      throw new Error(`[WebGlNv12EncoderSink] Program link failed: ${gl.getProgramInfoLog(prog)}`)
    this.program = prog

    this.src_tex = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, this.src_tex)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0)

    this.fbo_tex = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, this.fbo_tex)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, this.fbo_w, this.fbo_h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)

    this.fbo = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.fbo_tex, 0)
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
      throw new Error('[WebGlNv12EncoderSink] Incomplete NV12 output framebuffer.')
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)

    for (let i = 0; i < 2; i++) {
      let buf = gl.createBuffer()
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf)
      gl.bufferData(gl.PIXEL_PACK_BUFFER, this.nv12_byte_length, gl.STREAM_READ)
      this.pbo_ring[i] = buf
    }
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)

    this.ws = await new Promise<WebSocket>((arg0_resolve, arg1_reject) => {
      let sock = new WebSocket(this.options.wsUrl)
      sock.binaryType = 'arraybuffer'
      let settled = false
      sock.addEventListener('open', () => {
        if (settled)
          return
        settled = true
        arg0_resolve(sock)
      }, { once: true })
      sock.addEventListener('error', () => {
        if (settled)
          return
        settled = true
        arg1_reject(new Error(`[WebGlNv12EncoderSink] Failed connecting to ${this.options.wsUrl}`))
      }, { once: true })
    })

    this.ws.addEventListener('message', (arg0_ev) => {
      if (!(arg0_ev.data instanceof ArrayBuffer) || arg0_ev.data.byteLength < 1)
        return
      let dv = new DataView(arg0_ev.data)
      let op = dv.getUint8(0)
      if (op === RENDER_WS_OP_ACK_DONE && this.ack_resolve) {
        let res = this.ack_resolve
        this.ack_resolve = null
        this.ack_reject = null
        res()
      } else if (op === RENDER_WS_OP_ERROR) {
        let txt = new TextDecoder().decode(new Uint8Array(arg0_ev.data, 1))
        let err = new Error(`[WebGlNv12EncoderSink] Server FFmpeg error: ${txt}`)
        this.stream_error = err
        if (this.ack_reject) {
          let rej = this.ack_reject
          this.ack_resolve = null
          this.ack_reject = null
          rej(err)
        }
      }
    })
  }

  /**
   * Flushes any accumulated identical-frame repeat count packet to the Node FFmpeg feeder.
   *
   * @returns {void}
   */
  private flushPendingRepeats (): void {
    //Guard clauses
    if (this.pending_repeat_count <= 0 || !this.ws || this.ws.readyState !== WebSocket.OPEN)
      return

    //Function body
    let pkt = new Uint8Array(5)
    let dv = new DataView(pkt.buffer)
    dv.setUint8(0, RENDER_WS_OP_NV12_REPEAT)
    dv.setUint32(1, this.pending_repeat_count, true)
    this.ws.send(pkt)
    this.pending_repeat_count = 0
  }

  /**
   * Drains a completed PBO slot from GPU memory and transmits its NV12 frame over WebSocket.
   *
   * @param {number} arg0_slot
   *
   * @returns {Promise<void>}
   */
  private async drainPboSlot (arg0_slot: number): Promise<void> {
    //Convert from parameters
    let slot = arg0_slot

    //Declare local instance variables
    let fence = this.pbo_fences[slot]
    let gl = this.gl
    let pbo = this.pbo_ring[slot]

    //Guard clauses
    if (!gl || !fence || !pbo || !this.ws)
      return

    //Function body
    for (let spin = 0; spin < 2000; spin++) {
      let status = gl.clientWaitSync(fence, 0, 0)
      if (status === gl.ALREADY_SIGNALED || status === gl.CONDITION_SATISFIED)
        break
      if (status === gl.WAIT_FAILED)
        break
      await new Promise<void>((arg0_resolve) => setTimeout(arg0_resolve, 0))
    }
    gl.deleteSync(fence)
    this.pbo_fences[slot] = null

    for (; this.ws.bufferedAmount >= MAX_WS_BUFFERED_BYTES && this.ws.readyState === WebSocket.OPEN && !this.stream_error;)
      await new Promise<void>((arg0_resolve) => setTimeout(arg0_resolve, 2))

    if (this.stream_error)
      throw this.stream_error

    let dv = new DataView(this.packet_buf.buffer)
    dv.setUint8(0, RENDER_WS_OP_NV12_RAW)
    dv.setUint32(1, this.pbo_frame_indices[slot], true)

    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo)
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.packet_buf, 5, this.nv12_byte_length)
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)

    this.ws.send(this.packet_buf)
    this.has_sent_first_frame = true
  }

  /**
   * Packs the composite RGBA canvas into BT.709 NV12 on GPU (or emits a 5-byte RLE repeat when unchanged).
   *
   * @param {HTMLCanvasElement} arg0_canvas
   * @param {number} arg1_frame_index
   * @param {boolean} arg2_is_keyframe
   * @param {boolean} arg3_is_identical_to_prev
   *
   * @returns {Promise<void>}
   */
  public async encodeCanvas (
    arg0_canvas: HTMLCanvasElement,
    arg1_frame_index: number,
    arg2_is_keyframe: boolean,
    arg3_is_identical_to_prev: boolean
  ): Promise<void> {
    //Convert from parameters
    let canvas = arg0_canvas
    let frame_idx = arg1_frame_index
    let is_identical = Boolean(arg3_is_identical_to_prev)
    void arg2_is_keyframe

    //Guard clauses
    if (this.stream_error)
      throw this.stream_error
    let gl = this.gl
    if (!gl || !this.program || !this.fbo || !this.src_tex || !this.ws)
      throw new Error('[WebGlNv12EncoderSink] Sink not initialised.')

    //Function body
    this.submitted_frame_count++

    //Zero-bandwidth repeat path for completely identical consecutive frames
    if (is_identical && (this.has_sent_first_frame || this.pbo_fences[0] || this.pbo_fences[1])) {
      let prev_slot = 1 - this.pbo_slot
      if (this.pbo_fences[prev_slot])
        await this.drainPboSlot(prev_slot)
      this.pending_repeat_count++
      return
    }

    this.flushPendingRepeats()

    //Drain current slot if still holding an older frame
    let cur_slot = this.pbo_slot
    if (this.pbo_fences[cur_slot])
      await this.drainPboSlot(cur_slot)

    //Upload composite canvas -> render NV12 FBO -> kick async PBO readback
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.src_tex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas)

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo)
    gl.viewport(0, 0, this.fbo_w, this.fbo_h)
    gl.useProgram(this.program)
    gl.uniform1i(gl.getUniformLocation(this.program, 'u_tex'), 0)
    gl.uniform1f(gl.getUniformLocation(this.program, 'u_width'), this.options.width)
    gl.uniform1f(gl.getUniformLocation(this.program, 'u_height'), this.options.height)
    gl.drawArrays(gl.TRIANGLES, 0, 3)

    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo_ring[cur_slot])
    gl.readPixels(0, 0, this.fbo_w, this.fbo_h, gl.RGBA, gl.UNSIGNED_BYTE, 0)
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)

    this.pbo_fences[cur_slot] = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
    this.pbo_frame_indices[cur_slot] = frame_idx
    gl.flush()

    //Overlap readback of previous slot while GPU executes current slot
    let other_slot = 1 - cur_slot
    if (this.pbo_fences[other_slot])
      await this.drainPboSlot(other_slot)

    this.pbo_slot = other_slot
  }

  /**
   * Drains in-flight PBOs, flushes pending repeats, sends `OP_END_STREAM`, and awaits FFmpeg exit.
   *
   * @returns {Promise<void>}
   */
  public async flush (): Promise<void> {
    //Function body
    let first_slot = 1 - this.pbo_slot
    if (this.pbo_fences[first_slot])
      await this.drainPboSlot(first_slot)
    if (this.pbo_fences[this.pbo_slot])
      await this.drainPboSlot(this.pbo_slot)
    this.flushPendingRepeats()

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      let ack_promise = new Promise<void>((arg0_resolve, arg1_reject) => {
        this.ack_resolve = arg0_resolve
        this.ack_reject = arg1_reject
      })
      let end_pkt = new Uint8Array(5)
      let dv = new DataView(end_pkt.buffer)
      dv.setUint8(0, RENDER_WS_OP_END_STREAM)
      dv.setUint32(1, this.submitted_frame_count, true)
      this.ws.send(end_pkt)
      await ack_promise
    }
  }

  /**
   * Releases WebGL2 resources and closes the WebSocket.
   *
   * @returns {Promise<void>}
   */
  public async close (): Promise<void> {
    //Function body
    this.closed = true
    let gl = this.gl
    if (gl) {
      for (let i = 0; i < 2; i++) {
        if (this.pbo_fences[i]) {
          gl.deleteSync(this.pbo_fences[i]!)
          this.pbo_fences[i] = null
        }
        if (this.pbo_ring[i]) {
          gl.deleteBuffer(this.pbo_ring[i]!)
          this.pbo_ring[i] = null
        }
      }
      if (this.fbo) gl.deleteFramebuffer(this.fbo)
      if (this.fbo_tex) gl.deleteTexture(this.fbo_tex)
      if (this.src_tex) gl.deleteTexture(this.src_tex)
      if (this.program) gl.deleteProgram(this.program)
      this.gl = null
    }
    if (this.gl_canvas) {
      this.gl_canvas.width = 0
      this.gl_canvas.height = 0
      this.gl_canvas = null
    }
    if (this.ws) {
      try {
        this.ws.close()
      } catch {}
      this.ws = null
    }
  }
}
