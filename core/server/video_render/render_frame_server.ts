/**
 * Localhost zero-dependency RFC 6455 binary WebSocket frame sink + FFmpeg pipe manager +
 * persistent disk-cached ArcGIS basemap tile proxy for parallel 4K headless Chrome workers.
 *
 * Receives hardware-encoded Annex-B bitstreams (`webcodecs-nvenc`) or GPU-packed BT.709 NV12
 * buffers with RLE static-frame repeats (`webgl-nv12-ffmpeg`) and pipes them directly into
 * `ffmpeg-static` child processes with zero temporary PNGs on disk.
 *
 * @module core/server/video_render/render_frame_server
 */

import { spawn, type ChildProcess } from 'child_process'
import crypto from 'crypto'
import fs from 'fs'
import http, { type IncomingMessage, type Server, type ServerResponse } from 'http'
import type { Socket } from 'net'
import path from 'path'
import ffmpegPath from 'ffmpeg-static'
import type { VideoRenderBackendId, VideoRenderCodec } from '../../../common/video_render/video_render.ts'

export interface SliceStreamSpec {
  backend: VideoRenderBackendId
  bitrateBps: number
  codec: VideoRenderCodec
  cq: number
  fpsDen: number
  fpsNum: number
  gopFrames: number
  height: number
  maxrateBps: number
  nvencPreset: string
  outputPath: string
  sliceId: string
  width: number
}

interface ActiveSliceSession {
  bytesWritten: number
  ffmpeg: ChildProcess
  ffmpegClosePromise: Promise<void>
  ffmpegStderr: string
  framesReceived: number
  lastNv12Buf: Buffer | null
  spec: SliceStreamSpec
  writeChain: Promise<void>
}

let OP_ACK_DONE = 0x10
let OP_ENCODED_CHUNK = 0x01
let OP_END_STREAM = 0x04
let OP_ERROR = 0x12
let OP_NV12_RAW = 0x02
let OP_NV12_REPEAT = 0x03
let WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'


/**
 * Builds an unmasked RFC 6455 binary server-to-client WebSocket frame.
 *
 * @param {Buffer} arg0_payload
 *
 * @returns {Buffer}
 */
function encodeServerWsBinaryFrame (arg0_payload: Buffer): Buffer {
  //Convert from parameters
  let payload = arg0_payload

  //Declare local instance variables
  let len = payload.length
  let header: Buffer

  //Function body
  if (len < 126) {
    header = Buffer.allocUnsafe(2)
    header[0] = 0x82
    header[1] = len
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4)
    header[0] = 0x82
    header[1] = 126
    header.writeUInt16BE(len, 2)
  } else {
    header = Buffer.allocUnsafe(10)
    header[0] = 0x82
    header[1] = 127
    header.writeBigUInt64BE(BigInt(len), 2)
  }

  //Return statement
  return Buffer.concat([header, payload])
}


/**
 * Builds the `ffmpeg-static` CLI argument vector for a slice stream.
 *
 * @param {SliceStreamSpec} arg0_spec
 *
 * @returns {string[]}
 */
function buildSliceFfmpegArgs (arg0_spec: SliceStreamSpec): string[] {
  //Convert from parameters
  let spec = arg0_spec

  //Declare local instance variables
  let fps_expr = spec.fpsDen === 1 ? String(spec.fpsNum) : `${spec.fpsNum}/${spec.fpsDen}`

  //Function body
  if (spec.backend === 'webcodecs-nvenc') {
    let raw_fmt = spec.codec === 'hevc' ? 'hevc' : 'h264'
    let args = [
      '-y',
      '-hide_banner',
      '-loglevel', 'error',
      '-fflags', '+genpts',
      '-r', fps_expr,
      '-f', raw_fmt,
      '-i', 'pipe:0',
      '-c:v', 'copy',
    ]
    //Stamp exact CFR H.264 VUI timing metadata (tick_rate = 2*fps, fixed_frame_rate_flag = 1) so
    //hardware decoders & players lock to rock-steady CFR without overwriting native full-range colour tags.
    if (spec.codec === 'h264') {
      let tick_rate = spec.fpsDen === 1 ? String(spec.fpsNum*2) : `${spec.fpsNum*2}/${spec.fpsDen}`
      args.push('-bsf:v', `h264_metadata=tick_rate=${tick_rate}:fixed_frame_rate_flag=1`)
    }
    args.push('-f', 'matroska', spec.outputPath)
    return args
  }

  let nvenc_codec = spec.codec === 'hevc'
    ? 'hevc_nvenc'
    : (spec.codec === 'av1' ? 'av1_nvenc' : 'h264_nvenc')
  let bufsize = Math.round(spec.maxrateBps*2)
  let args = [
    '-y',
    '-hide_banner',
    '-loglevel', 'error',
    '-f', 'rawvideo',
    '-pix_fmt', 'nv12',
    '-s', `${spec.width}x${spec.height}`,
    '-r', fps_expr,
    '-i', 'pipe:0',
    '-c:v', nvenc_codec,
    '-preset', spec.nvencPreset || 'p3',
    '-tune', 'hq',
    '-rc', 'vbr',
    '-cq', String(spec.cq || 18),
    '-b:v', String(spec.bitrateBps),
    '-maxrate', String(spec.maxrateBps),
    '-bufsize', String(bufsize),
    '-pix_fmt', 'yuv420p',
    '-color_primaries', 'bt709',
    '-color_trc', 'bt709',
    '-colorspace', 'bt709',
    '-color_range', 'tv',
    '-g', String(spec.gopFrames || 48),
    '-bf', '0',
    '-spatial-aq', '1',
    '-temporal-aq', '1',
  ]
  if (spec.codec === 'h264')
    args.push('-profile:v', 'high', '-level', '5.1')
  args.push('-f', 'matroska', spec.outputPath)

  //Return statement
  return args
}


/**
 * Writes a buffer to an FFmpeg stdin stream respecting backpressure (`drain`).
 *
 * @param {NodeJS.WritableStream} arg0_stream
 * @param {Buffer} arg1_buf
 *
 * @returns {Promise<void>}
 */
function writeWithBackpressure (arg0_stream: NodeJS.WritableStream, arg1_buf: Buffer): Promise<void> {
  //Convert from parameters
  let buf = arg1_buf
  let stream = arg0_stream

  //Return statement
  if (stream.write(buf))
    return Promise.resolve()
  return new Promise<void>((arg0_resolve, arg1_reject) => {
    let onDrain = () => {
      stream.removeListener('error', onErr)
      arg0_resolve()
    }
    let onErr = (arg0_err: Error) => {
      stream.removeListener('drain', onDrain)
      arg1_reject(arg0_err)
    }
    stream.once('drain', onDrain)
    stream.once('error', onErr)
  })
}


/**
 * Localhost binary frame WebSocket server and persistent basemap tile cache proxy.
 */
export class RenderFrameServer {
  private readonly ffmpeg_bin: string
  private readonly in_flight_tiles = new Map<string, Promise<{ body: Buffer; contentType: string } | null>>()
  private port = 0
  private readonly registered_slices = new Map<string, SliceStreamSpec>()
  private server: Server | null = null
  private readonly tile_cache_dir: string
  private readonly tile_ram_cache = new Map<string, { body: Buffer; contentType: string }>()

  constructor (arg0_tile_cache_dir: string) {
    //Convert from parameters
    this.tile_cache_dir = path.resolve(arg0_tile_cache_dir)
    this.ffmpeg_bin = (ffmpegPath as unknown) as string
    if (!this.ffmpeg_bin || !fs.existsSync(this.ffmpeg_bin))
      throw new Error(`[RenderFrameServer] ffmpeg-static binary not found at: ${this.ffmpeg_bin}`)
  }

  /**
   * Starts listening on an ephemeral `127.0.0.1` port.
   *
   * @returns {Promise<number>}
   */
  public async start (): Promise<number> {
    //Function body
    fs.mkdirSync(this.tile_cache_dir, { recursive: true })
    this.server = http.createServer((arg0_req, arg1_res) => {
      void this.handleHttpRequest(arg0_req, arg1_res)
    })
    this.server.on('upgrade', (arg0_req, arg1_socket, arg2_head) => {
      this.handleWsUpgrade(arg0_req, arg1_socket as Socket, arg2_head)
    })

    await new Promise<void>((arg0_resolve) => {
      this.server!.listen(0, '127.0.0.1', () => arg0_resolve())
    })
    let addr = this.server.address() as { port: number }
    this.port = addr.port

    //Return statement
    return this.port
  }

  /**
   * Returns the local HTTP origin (`http://127.0.0.1:<port>`).
   *
   * @returns {string}
   */
  public getHttpOrigin (): string {
    //Return statement
    return `http://127.0.0.1:${this.port}`
  }

  /**
   * Registers a slice specification and returns its dedicated binary WebSocket URL.
   *
   * @param {SliceStreamSpec} arg0_spec
   *
   * @returns {string}
   */
  public registerSlice (arg0_spec: SliceStreamSpec): string {
    //Convert from parameters
    let spec = arg0_spec

    //Function body
    fs.mkdirSync(path.dirname(spec.outputPath), { recursive: true })
    this.registered_slices.set(spec.sliceId, spec)

    //Return statement
    return `ws://127.0.0.1:${this.port}/slice/${encodeURIComponent(spec.sliceId)}`
  }

  /**
   * Unregisters a completed or failed slice ID.
   *
   * @param {string} arg0_slice_id
   *
   * @returns {void}
   */
  public unregisterSlice (arg0_slice_id: string): void {
    //Function body
    this.registered_slices.delete(arg0_slice_id)
  }

  /**
   * Handles disk+RAM cached external ArcGIS basemap tile proxying with CORS headers.
   *
   * @param {IncomingMessage} arg0_req
   * @param {ServerResponse} arg1_res
   *
   * @returns {Promise<void>}
   */
  private async handleHttpRequest (arg0_req: IncomingMessage, arg1_res: ServerResponse): Promise<void> {
    //Convert from parameters
    let req = arg0_req
    let res = arg1_res

    //Function body
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS')
    if (req.method === 'OPTIONS') {
      res.statusCode = 204
      res.end()
      return
    }

    let parsed_url = new URL(req.url || '/', `http://127.0.0.1:${this.port}`)
    if (parsed_url.pathname !== '/tile-proxy') {
      res.statusCode = 404
      res.end('Not found')
      return
    }

    let remote_url = parsed_url.searchParams.get('url') || ''
    if (!remote_url.startsWith('https://')) {
      res.statusCode = 400
      res.end('Invalid tile url')
      return
    }

    let hash = crypto.createHash('sha1').update(remote_url).digest('hex')
    let ram_hit = this.tile_ram_cache.get(hash)
    if (ram_hit) {
      res.statusCode = 200
      res.setHeader('Content-Type', ram_hit.contentType)
      res.setHeader('Cache-Control', 'public, max-age=86400')
      res.end(ram_hit.body)
      return
    }

    let disk_bin = path.join(this.tile_cache_dir, `${hash}.bin`)
    let disk_meta = path.join(this.tile_cache_dir, `${hash}.meta`)
    if (fs.existsSync(disk_bin)) {
      try {
        let body = fs.readFileSync(disk_bin)
        let ct = fs.existsSync(disk_meta) ? fs.readFileSync(disk_meta, 'utf8').trim() : 'image/png'
        this.tile_ram_cache.set(hash, { body, contentType: ct })
        res.statusCode = 200
        res.setHeader('Content-Type', ct)
        res.setHeader('Cache-Control', 'public, max-age=86400')
        res.end(body)
        return
      } catch {}
    }

    let flight = this.in_flight_tiles.get(hash)
    if (!flight) {
      flight = (async () => {
        try {
          let r = await fetch(remote_url)
          if (!r.ok)
            return null
          let ab = await r.arrayBuffer()
          let body = Buffer.from(ab)
          let ct = r.headers.get('content-type') || 'image/png'
          try {
            fs.writeFileSync(disk_bin, body)
            fs.writeFileSync(disk_meta, ct, 'utf8')
          } catch {}
          this.tile_ram_cache.set(hash, { body, contentType: ct })
          return { body, contentType: ct }
        } catch {
          return null
        } finally {
          this.in_flight_tiles.delete(hash)
        }
      })()
      this.in_flight_tiles.set(hash, flight)
    }

    let fetched = await flight
    if (!fetched) {
      res.statusCode = 502
      res.end('Tile upstream failed')
      return
    }
    res.statusCode = 200
    res.setHeader('Content-Type', fetched.contentType)
    res.setHeader('Cache-Control', 'public, max-age=86400')
    res.end(fetched.body)
  }

  /**
   * Completes an RFC 6455 WebSocket handshake and streams binary packets to FFmpeg stdin.
   *
   * @param {IncomingMessage} arg0_req
   * @param {Socket} arg1_socket
   * @param {Buffer} arg2_head
   *
   * @returns {void}
   */
  private handleWsUpgrade (arg0_req: IncomingMessage, arg1_socket: Socket, arg2_head: Buffer): void {
    //Convert from parameters
    let head = arg2_head
    let req = arg0_req
    let socket = arg1_socket

    //Declare local instance variables
    let parsed_url = new URL(req.url || '/', `http://127.0.0.1:${this.port}`)
    let match = parsed_url.pathname.match(/^\/slice\/(.+)$/)
    let slice_id = match ? decodeURIComponent(match[1]) : ''
    let spec = this.registered_slices.get(slice_id)
    let ws_key = req.headers['sec-websocket-key']

    //Guard clauses
    if (!spec || typeof ws_key !== 'string') {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n')
      socket.destroy()
      return
    }

    //Function body
    let accept = crypto.createHash('sha1').update(ws_key + WS_GUID).digest('base64')
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    )
    socket.setNoDelay(true)

    let ff_args = buildSliceFfmpegArgs(spec)
    let ff = spawn(this.ffmpeg_bin, ff_args, { stdio: ['pipe', 'ignore', 'pipe'] })
    let stderr_chunks: string[] = []
    ff.stderr?.on('data', (arg0_d: Buffer) => {
      stderr_chunks.push(arg0_d.toString('utf8'))
    })

    let close_promise = new Promise<void>((arg0_resolve, arg1_reject) => {
      ff.once('error', (arg0_err) => arg1_reject(arg0_err))
      ff.once('close', (arg0_code) => {
        if (arg0_code === 0)
          arg0_resolve()
        else
          arg1_reject(new Error(`FFmpeg exited with code ${arg0_code}: ${stderr_chunks.join('').slice(-600)}`))
      })
    })
    //Prevent Node unhandledRejection if the FFmpeg child is terminated early on socket close/abort
    close_promise.catch(() => {})

    let session: ActiveSliceSession = {
      bytesWritten: 0,
      ffmpeg: ff,
      ffmpegClosePromise: close_promise,
      ffmpegStderr: '',
      framesReceived: 0,
      lastNv12Buf: null,
      spec,
      writeChain: Promise.resolve(),
    }

    let recv_chunks: Buffer[] = []
    let recv_len = 0
    let frag_chunks: Buffer[] = []
    let is_ended = false

    let sendErrorToClient = (arg0_msg: string): void => {
      if (socket.destroyed)
        return
      let msg_buf = Buffer.from(arg0_msg, 'utf8')
      let out = Buffer.allocUnsafe(1 + msg_buf.length)
      out[0] = OP_ERROR
      msg_buf.copy(out, 1)
      try {
        socket.write(encodeServerWsBinaryFrame(out))
      } catch {}
    }

    let dispatchBinaryMessage = (arg0_msg: Buffer): void => {
      if (arg0_msg.length < 1 || is_ended)
        return
      let op = arg0_msg[0]

      if (op === OP_ENCODED_CHUNK) {
        if (arg0_msg.length <= 6)
          return
        let payload = arg0_msg.subarray(6)
        session.framesReceived++
        session.bytesWritten += payload.length
        session.writeChain = session.writeChain.then(() => {
          if (!session.ffmpeg.stdin || session.ffmpeg.stdin.destroyed)
            return
          return writeWithBackpressure(session.ffmpeg.stdin, payload)
        })
        return
      }

      if (op === OP_NV12_RAW) {
        if (arg0_msg.length <= 5)
          return
        let payload = Buffer.from(arg0_msg.subarray(5))
        session.lastNv12Buf = payload
        session.framesReceived++
        session.bytesWritten += payload.length
        session.writeChain = session.writeChain.then(() => {
          if (!session.ffmpeg.stdin || session.ffmpeg.stdin.destroyed)
            return
          return writeWithBackpressure(session.ffmpeg.stdin, payload)
        })
        return
      }

      if (op === OP_NV12_REPEAT) {
        if (arg0_msg.length < 5)
          return
        let count = arg0_msg.readUInt32LE(1)
        let cached = session.lastNv12Buf
        if (!cached || count <= 0)
          return
        session.framesReceived += count
        session.bytesWritten += cached.length*count
        session.writeChain = session.writeChain.then(async () => {
          for (let i = 0; i < count; i++) {
            if (!session.ffmpeg.stdin || session.ffmpeg.stdin.destroyed)
              break
            await writeWithBackpressure(session.ffmpeg.stdin, cached)
          }
        })
        return
      }

      if (op === OP_END_STREAM) {
        is_ended = true
        void session.writeChain
          .then(async () => {
            if (session.ffmpeg.stdin && !session.ffmpeg.stdin.destroyed)
              session.ffmpeg.stdin.end()
            await session.ffmpegClosePromise
            if (!socket.destroyed)
              socket.write(encodeServerWsBinaryFrame(Buffer.from([OP_ACK_DONE])))
          })
          .catch((arg0_err: any) => {
            sendErrorToClient(String(arg0_err?.message || arg0_err))
          })
      }
    }

    let drainFrames = (): void => {
      if (recv_len < 2)
        return
      let flat = recv_chunks.length === 1 ? recv_chunks[0] : Buffer.concat(recv_chunks, recv_len)
      let offset = 0

      for (;;) {
        let avail = flat.length - offset
        if (avail < 2)
          break

        let b0 = flat[offset]
        let b1 = flat[offset + 1]
        let fin = (b0 & 0x80) !== 0
        let opcode = b0 & 0x0f
        let masked = (b1 & 0x80) !== 0
        let payload_len = b1 & 0x7f
        let header_len = 2

        if (payload_len === 126) {
          if (avail < 4)
            break
          payload_len = flat.readUInt16BE(offset + 2)
          header_len = 4
        } else if (payload_len === 127) {
          if (avail < 10)
            break
          payload_len = Number(flat.readBigUInt64BE(offset + 2))
          header_len = 10
        }

        let mask_len = masked ? 4 : 0
        let total_frame_len = header_len + mask_len + payload_len
        if (avail < total_frame_len)
          break

        let payload_start = offset + header_len + mask_len
        let payload = Buffer.allocUnsafe(payload_len)
        flat.copy(payload, 0, payload_start, payload_start + payload_len)

        if (masked) {
          let m0 = flat[offset + header_len]
          let m1 = flat[offset + header_len + 1]
          let m2 = flat[offset + header_len + 2]
          let m3 = flat[offset + header_len + 3]
          let mask_u32 = (m0 | (m1 << 8) | (m2 << 16) | (m3 << 24)) >>> 0
          let i = 0
          let aligned_end = payload_len - (payload_len & 3)
          for (; i < aligned_end; i += 4) {
            let v = payload.readUInt32LE(i)
            payload.writeUInt32LE((v ^ mask_u32) >>> 0, i)
          }
          let mask_bytes = [m0, m1, m2, m3]
          for (; i < payload_len; i++)
            payload[i] ^= mask_bytes[i & 3]
        }

        offset += total_frame_len

        if (opcode === 0x08) {
          //Close frame
          if (!is_ended && session.ffmpeg.stdin && !session.ffmpeg.stdin.destroyed)
            session.ffmpeg.stdin.end()
          socket.end()
          break
        } else if (opcode === 0x09) {
          //Ping -> Pong
          let pong = Buffer.allocUnsafe(2 + payload.length)
          pong[0] = 0x8a
          pong[1] = payload.length
          payload.copy(pong, 2)
          socket.write(pong)
        } else if (opcode === 0x02 || opcode === 0x00) {
          if (!fin) {
            frag_chunks.push(payload)
          } else if (frag_chunks.length > 0) {
            frag_chunks.push(payload)
            let joined = Buffer.concat(frag_chunks)
            frag_chunks = []
            dispatchBinaryMessage(joined)
          } else {
            dispatchBinaryMessage(payload)
          }
        }
      }

      if (offset === flat.length) {
        recv_chunks = []
        recv_len = 0
      } else {
        let rem = flat.subarray(offset)
        recv_chunks = [rem]
        recv_len = rem.length
      }
    }

    socket.on('data', (arg0_chunk: Buffer) => {
      recv_chunks.push(arg0_chunk)
      recv_len += arg0_chunk.length
      drainFrames()
    })

    socket.on('close', () => {
      if (!is_ended) {
        is_ended = true
        try {
          if (session.ffmpeg.stdin && !session.ffmpeg.stdin.destroyed)
            session.ffmpeg.stdin.end()
          session.ffmpeg.kill('SIGKILL')
        } catch {}
      }
    })

    if (head && head.length > 0) {
      recv_chunks.push(head)
      recv_len += head.length
      drainFrames()
    }
  }

  /**
   * Stops the local HTTP/WebSocket frame server cleanly.
   *
   * @returns {Promise<void>}
   */
  public async stop (): Promise<void> {
    //Function body
    this.registered_slices.clear()
    if (this.server) {
      let srv = this.server
      this.server = null
      await new Promise<void>((arg0_resolve) => {
        srv.close(() => arg0_resolve())
      })
    }
  }
}

