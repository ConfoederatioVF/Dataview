import fs from 'fs'
import type { IncomingMessage, ServerResponse } from 'http'

export interface SafePipeFileOptions {
  cache_control?: string
  content_disposition?: string
  content_type: string
  etag?: string
  extra_headers?: Record<string, string>
}


/**
 * Reads an HTTP request body up to `max_bytes`, guarding against memory exhaustion,
 * stream errors, and premature client aborts.
 *
 * @param {IncomingMessage} arg0_req
 * @param {ServerResponse} arg1_res
 * @param {number} arg2_max_bytes
 * @param {(arg0_body: Buffer) => void} arg3_on_complete
 *
 * @returns {void}
 */
export function readRequestBodyWithLimit (
  arg0_req: IncomingMessage,
  arg1_res: ServerResponse,
  arg2_max_bytes: number,
  arg3_on_complete: (arg0_body: Buffer) => void
): void {
  //Convert from parameters
  let max_bytes = Math.max(1024, Math.trunc(arg2_max_bytes))
  let on_complete = arg3_on_complete
  let req = arg0_req
  let res = arg1_res

  //Declare local instance variables
  let body_bytes = 0
  let body_chunks: Buffer[] = []
  let finished = false

  //Function body
  let abort = () => {
    finished = true
    body_chunks = []
  }

  req.on('data', (arg0_chunk: Buffer) => {
    if (finished)
      return
    let buf = Buffer.isBuffer(arg0_chunk) ? arg0_chunk : Buffer.from(arg0_chunk)
    body_bytes += buf.length
    if (body_bytes > max_bytes) {
      abort()
      safeSendJsonError(res, 413, {
        error: `Request body exceeds maximum allowed size (${max_bytes} bytes).`,
      })
      req.resume()
      return
    }
    body_chunks.push(buf)
  })

  req.once('aborted', abort)

  req.once('error', (arg0_err) => {
    if (finished)
      return
    abort()
    console.warn('[HttpStreamUtils] Request body stream error:', arg0_err)
    safeSendJsonError(res, 400, { error: 'Request stream interrupted' })
  })

  req.once('end', () => {
    if (finished || res.writableEnded || res.destroyed)
      return
    finished = true
    let merged = Buffer.concat(body_chunks)
    body_chunks = []
    on_complete(merged)
  })
}


/**
 * Streams a regular file from disk to an HTTP response with `isFile()` validation,
 * ETag/HEAD support, async `'error'` handling, and automatic FD cleanup on client abort.
 *
 * @param {string} arg0_file_path
 * @param {IncomingMessage} arg1_req
 * @param {ServerResponse} arg2_res
 * @param {SafePipeFileOptions} arg3_options
 *
 * @returns {void}
 */
export function safePipeFileToResponse (
  arg0_file_path: string,
  arg1_req: IncomingMessage,
  arg2_res: ServerResponse,
  arg3_options: SafePipeFileOptions
): void {
  //Convert from parameters
  let file_path = arg0_file_path
  let options = arg3_options
  let req = arg1_req
  let res = arg2_res

  //Declare local instance variables
  let stats: fs.Stats

  //Function body
  try {
    stats = fs.statSync(file_path)
  } catch {
    safeSendJsonError(res, 404, { error: 'File not found' })
    return
  }

  if (!stats.isFile()) {
    safeSendJsonError(res, 404, { error: 'Requested path is not a regular file' })
    return
  }

  let etag = options.etag || `"${stats.size}-${stats.mtimeMs}"`
  if (req.headers['if-none-match'] === etag) {
    res.statusCode = 304
    res.setHeader('ETag', etag)
    if (options.cache_control)
      res.setHeader('Cache-Control', options.cache_control)
    res.end()
    return
  }

  res.statusCode = 200
  res.setHeader('Content-Type', options.content_type)
  res.setHeader('Content-Length', stats.size)
  res.setHeader('ETag', etag)
  if (options.cache_control)
    res.setHeader('Cache-Control', options.cache_control)
  if (options.content_disposition)
    res.setHeader('Content-Disposition', options.content_disposition)
  if (options.extra_headers) {
    let keys = Object.keys(options.extra_headers)
    for (let i = 0; i < keys.length; i++)
      res.setHeader(keys[i], options.extra_headers[keys[i]])
  }

  if (req.method === 'HEAD') {
    res.end()
    return
  }

  let stream = fs.createReadStream(file_path)
  let destroyStream = () => {
    if (!stream.destroyed)
      stream.destroy()
  }

  stream.once('error', (arg0_err: NodeJS.ErrnoException) => {
    console.error(`[HttpStreamUtils] ReadStream error for ${file_path}:`, arg0_err?.code || arg0_err?.message || arg0_err)
    destroyStream()
    let status_code = arg0_err?.code === 'ENOENT' ? 404 : 500
    safeSendJsonError(res, status_code, { error: 'Failed to stream file from disk' })
  })

  res.once('close', () => {
    if (!res.writableFinished)
      destroyStream()
  })

  req.once('aborted', destroyStream)
  stream.pipe(res)
}


/**
 * Safely writes a JSON error response without ever throwing `ERR_HTTP_HEADERS_SENT`.
 * If response headers were already flushed, terminates the response stream cleanly instead.
 *
 * @param {ServerResponse} arg0_res
 * @param {number} arg1_status_code
 * @param {Record<string, any> | string} arg2_payload
 *
 * @returns {void}
 */
export function safeSendJsonError (
  arg0_res: ServerResponse,
  arg1_status_code: number,
  arg2_payload: Record<string, any> | string
): void {
  //Convert from parameters
  let payload = arg2_payload
  let res = arg0_res
  let status_code = arg1_status_code

  //Guard clauses
  if (!res || res.destroyed || res.writableEnded)
    return

  //Function body
  if (res.headersSent) {
    try {
      res.destroy()
    } catch {}
    return
  }

  try {
    let body = typeof payload === 'string' ? JSON.stringify({ error: payload }) : JSON.stringify(payload)
    res.statusCode = status_code
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.end(body)
  } catch {
    try {
      res.destroy()
    } catch {}
  }
}
