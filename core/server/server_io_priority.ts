/**
 * Process-wide foreground HTTP & disk I/O priority gate so background archive prewarming
 * and cache warming immediately yield to live user requests and never thrash HDD heads.
 *
 * @module core/server/server_io_priority
 */

let DEFAULT_IDLE_GRACE_MS = 400
let DEFAULT_POLL_MS = 25

let active_disk_io_count = 0
let active_http_request_count = 0
let last_foreground_activity_ms = 0
let waiting_wakers = new Set<() => void>()

export interface BackgroundIoWaitOptions {
  grace_ms?: number
  poll_ms?: number
  should_abort?: () => boolean
}


/**
 * Immediately wakes all background I/O waiters so priority-promoted tasks resume without polling delay.
 *
 * @returns {void}
 */
export function wakeBackgroundIoWaiters (): void {
  //Function body
  waiting_wakers.forEach((arg0_wake) => {
    try {
      arg0_wake()
    } catch {}
  })
}


/**
 * Allocates an 8-byte-aligned Buffer without unnecessary synchronous zero-fill when possible.
 *
 * @param {number} arg0_byte_length
 *
 * @returns {Buffer}
 */
export function allocAlignedBuffer (arg0_byte_length: number): Buffer {
  //Convert from parameters
  let byte_length = Math.max(0, Math.floor(arg0_byte_length))

  //Guard clauses
  if (byte_length === 0)
    return Buffer.alloc(0)

  //Function body
  let unsafe_buf = Buffer.allocUnsafeSlow(byte_length)
  if ((unsafe_buf.byteOffset & 7) === 0)
    return unsafe_buf

  //Return statement
  return Buffer.from(new ArrayBuffer(byte_length))
}


/**
 * Marks a foreground on-demand disk read as active and returns an idempotent release callback.
 *
 * @returns {() => void}
 */
export function beginForegroundDiskIo (): () => void {
  //Declare local instance variables
  let released = false

  //Function body
  active_disk_io_count++
  last_foreground_activity_ms = Date.now()

  //Return statement
  return () => {
    if (released)
      return
    released = true
    active_disk_io_count = Math.max(0, active_disk_io_count - 1)
    last_foreground_activity_ms = Date.now()
  }
}


/**
 * Marks an incoming HTTP request as active and returns an idempotent release callback.
 *
 * @returns {() => void}
 */
export function beginForegroundHttpRequest (): () => void {
  //Declare local instance variables
  let released = false

  //Function body
  active_http_request_count++
  last_foreground_activity_ms = Date.now()

  //Return statement
  return () => {
    if (released)
      return
    released = true
    active_http_request_count = Math.max(0, active_http_request_count - 1)
    last_foreground_activity_ms = Date.now()
  }
}


/**
 * Returns live counters for diagnostic inspection of foreground activity.
 *
 * @returns {{ active_disk_io: number; active_http: number; idle_ms: number }}
 */
export function getForegroundIoSnapshot (): {
  active_disk_io: number
  active_http: number
  idle_ms: number
} {
  //Declare local instance variables
  let idle_ms = last_foreground_activity_ms > 0 ? Math.max(0, Date.now() - last_foreground_activity_ms) : Number.MAX_SAFE_INTEGER

  //Return statement
  return {
    active_disk_io: active_disk_io_count,
    active_http: active_http_request_count,
    idle_ms,
  }
}


/**
 * Reports whether any foreground HTTP request or disk read is active or within its post-request idle grace window.
 *
 * @param {number} [arg0_grace_ms=400]
 *
 * @returns {boolean}
 */
export function isForegroundIoBusy (arg0_grace_ms?: number): boolean {
  //Convert from parameters
  let grace_ms = (arg0_grace_ms !== undefined) ? Math.max(0, arg0_grace_ms) : DEFAULT_IDLE_GRACE_MS

  //Guard clauses
  if (active_http_request_count > 0 || active_disk_io_count > 0)
    return true
  if (grace_ms <= 0 || last_foreground_activity_ms <= 0)
    return false

  //Return statement
  return (Date.now() - last_foreground_activity_ms) < grace_ms
}


/**
 * Awaits until foreground HTTP and disk activity has remained idle for `grace_ms`.
 * Returns `false` if `should_abort()` becomes true while waiting.
 *
 * @param {BackgroundIoWaitOptions} [arg0_options]
 *
 * @returns {Promise<boolean>}
 */
export async function waitForBackgroundIoSlotAsync (arg0_options?: BackgroundIoWaitOptions): Promise<boolean> {
  //Convert from parameters
  let options = (arg0_options) ? arg0_options : {}

  //Declare local instance variables
  let grace_ms = (options.grace_ms !== undefined) ? Math.max(0, options.grace_ms) : DEFAULT_IDLE_GRACE_MS
  let poll_ms = (options.poll_ms !== undefined) ? Math.max(10, options.poll_ms) : DEFAULT_POLL_MS
  let should_abort = options.should_abort

  //Function body
  for (; isForegroundIoBusy(grace_ms);) {
    if (should_abort && should_abort())
      return false
    await new Promise<void>((arg0_resolve) => {
      let done = false
      let timer: NodeJS.Timeout
      let finish = () => {
        if (done)
          return
        done = true
        clearTimeout(timer)
        waiting_wakers.delete(finish)
        arg0_resolve()
      }
      waiting_wakers.add(finish)
      timer = setTimeout(finish, poll_ms)
      if (typeof timer.unref === 'function')
        timer.unref()
    })
  }

  if (should_abort && should_abort())
    return false

  //Return statement
  return true
}
