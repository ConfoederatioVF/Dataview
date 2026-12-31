import fs from 'fs'
import http from 'http'
import path from 'path'

export interface HealthProbeResult {
  latency_ms: number
  ok: boolean
  reason: string
  rss_mb: number | null
  status_code: number
}

export interface ChildHealthWatchdogOptions {
  child_pid: number
  health_path: string
  interval_ms: number
  max_failures: number
  max_rss_mb?: number
  on_unresponsive: (arg0_reason: string) => void
  port: number
  startup_grace_ms: number
  timeout_ms: number
}

let MAX_EVENT_LOG_BYTES = 512*1024
let TRIM_EVENT_LOG_BYTES = 256*1024


/**
 * Appends a GMT+0 timestamped diagnostic line to the bounded autorun supervisor event log,
 * automatically trimming older history once the log exceeds 512 KB.
 *
 * @param {string} arg0_root_dir
 * @param {string} arg1_log_rel_path
 * @param {string} arg2_message
 *
 * @returns {void}
 */
export function appendAutorunEventLog (
  arg0_root_dir: string,
  arg1_log_rel_path: string,
  arg2_message: string
): void {
  //Convert from parameters
  let log_rel_path = arg1_log_rel_path
  let message = arg2_message
  let root_dir = arg0_root_dir

  //Guard clauses
  if (!log_rel_path)
    return

  //Declare local instance variables
  let clean_msg = String(message || '').replace(/[\r\n]+/g, ' | ').trim()
  let line = `[${new Date().toISOString()}] ${clean_msg}\n`
  let log_abs = path.resolve(root_dir, log_rel_path)

  //Function body
  try {
    fs.mkdirSync(path.dirname(log_abs), { recursive: true })
    if (fs.existsSync(log_abs)) {
      let st = fs.statSync(log_abs)
      if (st.size > MAX_EVENT_LOG_BYTES) {
        let existing = fs.readFileSync(log_abs)
        let tail = existing.subarray(Math.max(0, existing.length - TRIM_EVENT_LOG_BYTES))
        let nl = tail.indexOf(0x0a)
        let trimmed = nl >= 0 ? tail.subarray(nl + 1) : tail
        fs.writeFileSync(log_abs, trimmed)
      }
    }
    fs.appendFileSync(log_abs, line, 'utf8')
  } catch {}
}


/**
 * Extracts a compact one-line diagnostic summary from a Node.js fatal/uncaught JSON report
 * before the supervisor unlinks the temporary report file.
 *
 * @param {string} arg0_report_path
 *
 * @returns {string}
 */
export function extractDiagnosticReportSummary (arg0_report_path: string): string {
  //Convert from parameters
  let report_path = arg0_report_path

  //Guard clauses
  if (!report_path || !fs.existsSync(report_path))
    return ''

  //Function body
  try {
    let parsed = JSON.parse(fs.readFileSync(report_path, 'utf8'))
    let header = parsed?.header || {}
    let js_heap = parsed?.javascriptHeap || {}
    let js_stack = parsed?.javascriptStack || {}
    let parts: string[] = []

    if (header.event)
      parts.push(`event="${header.event}"`)
    if (header.trigger)
      parts.push(`trigger="${header.trigger}"`)
    if (js_stack.message)
      parts.push(`js="${String(js_stack.message).slice(0, 240)}"`)
    if (Array.isArray(js_stack.stack) && js_stack.stack.length > 0)
      parts.push(`top_frames="${js_stack.stack.slice(0, 3).join(' <- ').slice(0, 320)}"`)
    if (typeof js_heap.usedMemory === 'number' && typeof js_heap.heapLimit === 'number') {
      let used_mb = Math.round(js_heap.usedMemory/(1024*1024))
      let limit_mb = Math.round(js_heap.heapLimit/(1024*1024))
      parts.push(`heap=${used_mb}/${limit_mb}MB`)
    }
    if (typeof header.rss === 'number')
      parts.push(`rss=${Math.round(header.rss/(1024*1024))}MB`)

    //Return statement
    return parts.join(' ')
  } catch {
    return ''
  }
}


/**
 * Performs a single isolated loopback HTTP GET probe against the supervised server's health endpoint.
 *
 * @param {number} arg0_port
 * @param {string} arg1_path
 * @param {number} arg2_timeout_ms
 *
 * @returns {Promise<HealthProbeResult>}
 */
export function probeLocalHealthAsync (
  arg0_port: number,
  arg1_path: string,
  arg2_timeout_ms: number
): Promise<HealthProbeResult> {
  //Convert from parameters
  let health_path = arg1_path.startsWith('/') ? arg1_path : `/${arg1_path}`
  let port = Math.trunc(arg0_port)
  let timeout_ms = Math.max(500, Math.trunc(arg2_timeout_ms))

  //Return statement
  return new Promise<HealthProbeResult>((arg0_resolve) => {
    let settled = false
    let start_ms = Date.now()
    let req: http.ClientRequest | null = null
    let timer: NodeJS.Timeout | null = null

    let finish = (arg0_ok: boolean, arg1_status_code: number, arg2_reason: string, arg3_rss_mb: number | null = null) => {
      if (settled)
        return
      settled = true
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      if (req && !req.destroyed) {
        try {
          req.destroy()
        } catch {}
      }
      arg0_resolve({
        latency_ms: Date.now() - start_ms,
        ok: arg0_ok,
        reason: arg2_reason,
        rss_mb: arg3_rss_mb,
        status_code: arg1_status_code,
      })
    }

    timer = setTimeout(() => {
      finish(false, 0, `timeout after ${timeout_ms}ms`)
    }, timeout_ms)
    if (typeof timer.unref === 'function')
      timer.unref()

    try {
      req = http.get(
        {
          agent: false,
          headers: { Connection: 'close', 'User-Agent': 'Dataview-Supervisor-HealthCheck/1.0' },
          host: '127.0.0.1',
          path: health_path,
          port: port,
          timeout: timeout_ms,
        },
        (arg0_res) => {
          let body_chunks: Buffer[] = []
          let code = arg0_res.statusCode || 0
          arg0_res.on('data', (arg0_chunk: Buffer) => {
            if (body_chunks.length < 4)
              body_chunks.push(Buffer.from(arg0_chunk))
          })
          arg0_res.once('end', () => {
            let rss_mb: number | null = null
            if (body_chunks.length > 0) {
              try {
                let parsed = JSON.parse(Buffer.concat(body_chunks).toString('utf8'))
                if (typeof parsed?.rss_mb === 'number' && Number.isFinite(parsed.rss_mb))
                  rss_mb = parsed.rss_mb
              } catch {}
            }
            if (code >= 200 && code < 300)
              finish(true, code, 'ok', rss_mb)
            else
              finish(false, code, `HTTP ${code}`, rss_mb)
          })
          arg0_res.once('error', (arg0_err) => {
            finish(false, code, arg0_err?.message || 'response stream error')
          })
        }
      )

      req.once('timeout', () => {
        finish(false, 0, `socket timeout after ${timeout_ms}ms`)
      })
      req.once('error', (arg0_err: NodeJS.ErrnoException) => {
        finish(false, 0, arg0_err?.code || arg0_err?.message || 'connection error')
      })
    } catch (arg0_err: any) {
      finish(false, 0, arg0_err?.message || 'request error')
    }
  })
}


/**
 * Starts a periodic HTTP liveness watchdog for a running Vite child process.
 * Triggers `on_unresponsive` after `max_failures` consecutive failed probes once startup grace passes
 * (or immediately after the server has responded healthy at least once).
 *
 * @param {ChildHealthWatchdogOptions} arg0_options
 *
 * @returns {{ stop: () => void }}
 */
export function startChildHealthWatchdog (
  arg0_options: ChildHealthWatchdogOptions
): { stop: () => void } {
  //Convert from parameters
  let options = arg0_options

  //Declare local instance variables
  let consecutive_failures = 0
  let consecutive_rss_breaches = 0
  let has_become_healthy = false
  let in_flight = false
  let interval_ms = Math.max(3000, options.interval_ms)
  let max_failures = Math.max(2, options.max_failures)
  let max_rss_mb = (options.max_rss_mb && options.max_rss_mb > 0) ? options.max_rss_mb : 0
  let started_ms = Date.now()
  let startup_grace_ms = Math.max(5000, options.startup_grace_ms)
  let stopped = false
  let timer: NodeJS.Timeout | null = null

  //Function body
  let scheduleNext = (arg0_delay_ms: number) => {
    if (stopped)
      return
    timer = setTimeout(() => {
      timer = null
      void runTick()
    }, arg0_delay_ms)
    if (typeof timer.unref === 'function')
      timer.unref()
  }

  let runTick = async () => {
    if (stopped || in_flight)
      return
    in_flight = true
    try {
      let probe = await probeLocalHealthAsync(options.port, options.health_path, options.timeout_ms)
      if (stopped)
        return

      if (probe.ok) {
        has_become_healthy = true
        consecutive_failures = 0
        if (max_rss_mb > 0 && probe.rss_mb !== null && probe.rss_mb > max_rss_mb) {
          consecutive_rss_breaches++
          if (consecutive_rss_breaches >= max_failures) {
            stopped = true
            let reason = `RSS ceiling exceeded ${consecutive_rss_breaches}x on PID ${options.child_pid} (${probe.rss_mb} MB > ${max_rss_mb} MB)`
            options.on_unresponsive(reason)
            return
          }
        } else {
          consecutive_rss_breaches = 0
        }
        scheduleNext(interval_ms)
        return
      }

      let elapsed_ms = Date.now() - started_ms
      if (!has_become_healthy && elapsed_ms < startup_grace_ms) {
        scheduleNext(Math.min(interval_ms, 5000))
        return
      }

      consecutive_failures++
      if (consecutive_failures >= max_failures) {
        stopped = true
        let reason = `health check failed ${consecutive_failures}x on PID ${options.child_pid} (${probe.reason})`
        options.on_unresponsive(reason)
        return
      }

      scheduleNext(Math.min(interval_ms, 5000))
    } finally {
      in_flight = false
    }
  }

  scheduleNext(Math.min(interval_ms, 5000))

  //Return statement
  return {
    stop: () => {
      stopped = true
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
    },
  }
}
