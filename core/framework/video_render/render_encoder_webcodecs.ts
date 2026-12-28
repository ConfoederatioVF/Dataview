/**
 * Zero-copy GPU hardware video encoder backend powered by Chromium WebCodecs `VideoEncoder`.
 *
 * Encodes GPU-backed 3840x2160 `<canvas>` surfaces directly via RTX NVENC (`avc1.640033` /
 * `hev1.1.6.L150.90` / `av01.0.12M.08`) with zero `gl.readPixels` CPU readback, streaming
 * compact Annex-B bitstream packets over a localhost binary WebSocket into FFmpeg (`-c:v copy`).
 *
 * @module core/framework/video_render/render_encoder_webcodecs
 */

import {
  RENDER_WS_OP_ACK_DONE,
  RENDER_WS_OP_ENCODED_CHUNK,
  RENDER_WS_OP_END_STREAM,
  RENDER_WS_OP_ERROR,
  type RenderEncoderSink,
  type RenderVideoCodec,
} from './render_driver_types.ts'

export interface WebCodecsSinkOptions {
  bitrateBps: number
  codec: RenderVideoCodec
  cq?: number
  fpsDen: number
  fpsNum: number
  height: number
  width: number
  wsUrl: string
}

let MAX_ENCODE_QUEUE_SIZE = 20
let MAX_WS_BUFFERED_BYTES = 16*1024*1024


/**
 * Resolves the ordered list of WebCodecs codec strings to probe for a requested codec family.
 *
 * @param {RenderVideoCodec} arg0_codec
 *
 * @returns {string[]}
 */
function resolveWebCodecsCandidates (arg0_codec: RenderVideoCodec): string[] {
  //Convert from parameters
  let codec = arg0_codec

  //Return statement
  if (codec === 'hevc')
    return ['hev1.1.6.L150.90', 'hvc1.1.6.L150.90', 'hev1.1.6.L153.90']
  if (codec === 'av1')
    return ['av01.0.12M.08', 'av01.0.13M.08']
  return ['avc1.640033', 'avc1.640034', 'avc1.4d0033']
}


/**
 * Hardware WebCodecs encoder sink streaming Annex-B packets directly to the Node FFmpeg muxer.
 */
export class WebCodecsEncoderSink implements RenderEncoderSink {
  public readonly backendId = 'webcodecs-nvenc' as const
  private ack_reject: ((arg0_err: Error) => void) | null = null
  private ack_resolve: (() => void) | null = null
  private closed = false
  private dequeue_waiters: Array<() => void> = []
  private encode_error: Error | null = null
  private encoder: VideoEncoder | null = null
  private encoded_frame_count = 0
  private readonly frame_duration_us: number
  private readonly options: WebCodecsSinkOptions
  private submitted_frame_count = 0
  private use_quantizer_mode = false
  private ws: WebSocket | null = null

  constructor (arg0_options: WebCodecsSinkOptions) {
    //Convert from parameters
    this.options = arg0_options
    this.frame_duration_us = Math.round((1000000*arg0_options.fpsDen)/arg0_options.fpsNum)
  }

  /**
   * Opens the binary WebSocket transport and configures hardware-accelerated `VideoEncoder`.
   *
   * @returns {Promise<void>}
   */
  public async init (): Promise<void> {
    //Guard clauses
    if (typeof VideoEncoder === 'undefined')
      throw new Error('[WebCodecsEncoderSink] VideoEncoder API is unavailable in this browser context.')

    //Declare local instance variables
    let candidates = resolveWebCodecsCandidates(this.options.codec)
    let fps = this.options.fpsNum/this.options.fpsDen
    let selected_config: VideoEncoderConfig | null = null

    //Function body: prefer constant-QP ('quantizer') mode when `cq` is configured so every IDR and P-frame
    //maintains crisp, steady quality without 2+ MB VBR keyframe bitrate spikes that stall hardware decoders.
    let want_quantizer = Boolean(this.options.codec === 'h264' && this.options.cq && this.options.cq > 0)
    for (let i = 0; i < candidates.length; i++) {
      let cand_codec = candidates[i]
      let mode_attempts: Array<'quantizer' | 'variable'> = want_quantizer ? ['quantizer', 'variable'] : ['variable']
      for (let m = 0; m < mode_attempts.length; m++) {
        let bm = mode_attempts[m]
        let base_cfg: VideoEncoderConfig = {
          bitrateMode: bm,
          codec: cand_codec,
          framerate: fps,
          hardwareAcceleration: 'prefer-hardware',
          height: this.options.height,
          latencyMode: 'quality',
          width: this.options.width,
          ...(bm === 'variable' ? { bitrate: this.options.bitrateBps } : {}),
          ...(this.options.codec === 'h264' ? { avc: { format: 'annexb' } } : {}),
          ...(this.options.codec === 'hevc' ? { hevc: { format: 'annexb' } as any } : {}),
        }
        try {
          let support = await VideoEncoder.isConfigSupported(base_cfg)
          if (support.supported) {
            selected_config = base_cfg
            this.use_quantizer_mode = bm === 'quantizer'
            break
          }
        } catch {}
      }
      if (selected_config)
        break
    }

    if (!selected_config)
      throw new Error(`[WebCodecsEncoderSink] No supported 4K hardware VideoEncoder config found for codec=${this.options.codec}.`)

    //Connect binary WebSocket to local Node FFmpeg muxer
    this.ws = await new Promise<WebSocket>((arg0_resolve, arg1_reject) => {
      let sock = new WebSocket(this.options.wsUrl)
      sock.binaryType = 'arraybuffer'
      let settled = false
      let onOpen = () => {
        if (settled)
          return
        settled = true
        arg0_resolve(sock)
      }
      let onErr = () => {
        if (settled)
          return
        settled = true
        arg1_reject(new Error(`[WebCodecsEncoderSink] Failed connecting to frame server at ${this.options.wsUrl}`))
      }
      sock.addEventListener('open', onOpen, { once: true })
      sock.addEventListener('error', onErr, { once: true })
    })

    this.ws.addEventListener('message', (arg0_ev) => {
      if (!(arg0_ev.data instanceof ArrayBuffer) || arg0_ev.data.byteLength < 1)
        return
      let view = new DataView(arg0_ev.data)
      let op = view.getUint8(0)
      if (op === RENDER_WS_OP_ACK_DONE && this.ack_resolve) {
        let res = this.ack_resolve
        this.ack_resolve = null
        this.ack_reject = null
        res()
      } else if (op === RENDER_WS_OP_ERROR) {
        let msg_bytes = new Uint8Array(arg0_ev.data, 1)
        let msg_txt = new TextDecoder().decode(msg_bytes)
        let err = new Error(`[WebCodecsEncoderSink] Server muxer error: ${msg_txt}`)
        this.encode_error = err
        if (this.ack_reject) {
          let rej = this.ack_reject
          this.ack_resolve = null
          this.ack_reject = null
          rej(err)
        }
      }
    })

    this.ws.addEventListener('close', () => {
      if (!this.closed && this.ack_reject) {
        let rej = this.ack_reject
        this.ack_resolve = null
        this.ack_reject = null
        rej(new Error('[WebCodecsEncoderSink] WebSocket closed unexpectedly before muxer ACK.'))
      }
    })

    this.encoder = new VideoEncoder({
      error: (arg0_err) => {
        this.encode_error = arg0_err instanceof Error ? arg0_err : new Error(String(arg0_err))
        this.wakeDequeueWaiters()
      },
      output: (arg0_chunk) => {
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN)
          return
        let payload_len = arg0_chunk.byteLength
        let packet = new Uint8Array(6 + payload_len)
        let dv = new DataView(packet.buffer)
        dv.setUint8(0, RENDER_WS_OP_ENCODED_CHUNK)
        dv.setUint32(1, this.encoded_frame_count, true)
        dv.setUint8(5, arg0_chunk.type === 'key' ? 1 : 0)
        arg0_chunk.copyTo(packet.subarray(6))
        this.ws.send(packet)
        this.encoded_frame_count++
      },
    })

    this.encoder.ondequeue = () => {
      this.wakeDequeueWaiters()
    }
    this.encoder.configure(selected_config)
  }

  /**
   * Resolves any pending queue-drain promises when NVENC completes a frame.
   *
   * @returns {void}
   */
  private wakeDequeueWaiters (): void {
    //Function body
    if (this.dequeue_waiters.length === 0)
      return
    let waiters = this.dequeue_waiters
    this.dequeue_waiters = []
    for (let i = 0; i < waiters.length; i++)
      waiters[i]()
  }

  /**
   * Encodes a GPU-backed 4K canvas directly into hardware NVENC via zero-copy `VideoFrame`.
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
    let is_keyframe = arg2_is_keyframe
    void arg3_is_identical_to_prev

    //Guard clauses
    if (this.encode_error)
      throw this.encode_error
    if (!this.encoder || !this.ws || this.ws.readyState !== WebSocket.OPEN)
      throw new Error('[WebCodecsEncoderSink] Encoder or WebSocket is not ready.')

    //Apply tight GPU queue and WebSocket socket backpressure without polling sleeps
    for (; this.encoder.encodeQueueSize >= MAX_ENCODE_QUEUE_SIZE && !this.encode_error;) {
      await new Promise<void>((arg0_resolve) => {
        this.dequeue_waiters.push(arg0_resolve)
      })
    }
    for (; this.ws.bufferedAmount >= MAX_WS_BUFFERED_BYTES && this.ws.readyState === WebSocket.OPEN && !this.encode_error;) {
      await new Promise<void>((arg0_resolve) => setTimeout(arg0_resolve, 2))
    }

    if (this.encode_error)
      throw this.encode_error

    //Function body: capture an immutable GPU ImageBitmap snapshot before constructing VideoFrame so
    //subsequent draws onto `canvas` can never race with asynchronous hardware NVENC encoding.
    let ts_us = Math.round((frame_idx*1000000*this.options.fpsDen)/this.options.fpsNum)
    let snapshot = await createImageBitmap(canvas)
    let video_frame: VideoFrame | null = null
    try {
      video_frame = new VideoFrame(snapshot, {
        duration: this.frame_duration_us,
        timestamp: ts_us,
      })
      let encode_opts: VideoEncoderEncodeOptions = { keyFrame: is_keyframe }
      if (this.use_quantizer_mode && this.options.cq)
        (encode_opts as any).avc = { quantizer: Math.max(12, Math.min(40, Math.round(this.options.cq))) }
      this.encoder.encode(video_frame, encode_opts)
      this.submitted_frame_count++
    } finally {
      if (video_frame)
        video_frame.close()
      snapshot.close()
    }
  }

  /**
   * Flushes hardware NVENC pipeline, sends `OP_END_STREAM`, and awaits FFmpeg muxer finalisation.
   *
   * @returns {Promise<void>}
   */
  public async flush (): Promise<void> {
    //Guard clauses
    if (this.encode_error)
      throw this.encode_error

    //Function body
    if (this.encoder && this.encoder.state === 'configured')
      await this.encoder.flush()

    if (this.encode_error)
      throw this.encode_error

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
   * Closes the WebCodecs encoder and WebSocket cleanly.
   *
   * @returns {Promise<void>}
   */
  public async close (): Promise<void> {
    //Function body
    this.closed = true
    if (this.encoder) {
      try {
        if (this.encoder.state !== 'closed')
          this.encoder.close()
      } catch {}
      this.encoder = null
    }
    if (this.ws) {
      try {
        this.ws.close()
      } catch {}
      this.ws = null
    }
  }
}

