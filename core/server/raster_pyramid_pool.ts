import { Worker } from 'worker_threads'
import type { PyramidCompileResult, PyramidCompileTask } from './raster_pyramid_worker.ts'

export interface CompiledPyramidBuffers {
  codec?: number
  full_v2_wire?: Buffer
  full_wire: Buffer
  lod0_wire: Buffer
  mask_mtime_ms: number
  mask_sha1?: string
  mask_size?: number
  source_mtime_ms: number
  source_sha1?: string
  source_size?: number
}

interface PoolSlot {
  active_reject?: ((arg0_err: Error) => void) | null
  busy: boolean
  dead: boolean
  worker: Worker
}

interface QueuedCompileJob {
  priority: 'high' | 'low'
  reject: (arg0_err: Error) => void
  resolve: (arg0_res: CompiledPyramidBuffers | null) => void
  run: () => Promise<CompiledPyramidBuffers | null>
  signal?: AbortSignal
}

let compile_job_queue: QueuedCompileJob[] = []
let compile_queue_active = 0
let pool_idle_timer: NodeJS.Timeout | null = null
let pool_slots: PoolSlot[] = []
let slot_waiters: Array<{
  max_workers: number
  resolve: (arg0_slot: PoolSlot | null) => void
  worker_url: URL
}> = []

/**
 * Enqueues a pyramid compile job so interactive 'high' jobs always overtake 'low' background prewarm jobs.
 *
 * @param {'high' | 'low'} arg0_priority
 * @param {number} arg1_max_concurrency
 * @param {AbortSignal | undefined} arg2_signal
 * @param {() => Promise<CompiledPyramidBuffers | null>} arg3_run
 *
 * @returns {Promise<CompiledPyramidBuffers | null>}
 */
export function enqueueCompileJob (
  arg0_priority: 'high' | 'low',
  arg1_max_concurrency: number,
  arg2_signal: AbortSignal | undefined,
  arg3_run: () => Promise<CompiledPyramidBuffers | null>
): Promise<CompiledPyramidBuffers | null> {
  //Convert from parameters
  let max_concurrency = arg1_max_concurrency
  let priority = arg0_priority
  let run = arg3_run
  let signal = arg2_signal

  //Guard clauses
  if (signal?.aborted)
    return Promise.resolve(null)

  //Return statement
  return new Promise((resolve, reject) => {
    let job: QueuedCompileJob = { priority, reject, resolve, run, signal }
    if (priority === 'high') {
      let insert_idx = compile_job_queue.findIndex((arg0_j) => arg0_j.priority === 'low')
      if (insert_idx === -1)
        compile_job_queue.push(job)
      else
        compile_job_queue.splice(insert_idx, 0, job)
    } else {
      compile_job_queue.push(job)
    }
    pumpCompileQueue(max_concurrency)
  })
}


/**
 * Promotes a queued low-priority compile job matching the given signal ahead of other low-priority jobs.
 *
 * @param {AbortSignal | undefined} arg0_signal
 *
 * @returns {void}
 */
export function promoteQueuedCompileJob (arg0_signal: AbortSignal | undefined): void {
  //Convert from parameters
  let signal = arg0_signal

  //Guard clauses
  if (!signal)
    return

  //Function body
  let idx = compile_job_queue.findIndex((arg0_j) => arg0_j.signal === signal)
  if (idx === -1)
    return

  let job = compile_job_queue[idx]
  if (job.priority === 'high')
    return

  job.priority = 'high'
  compile_job_queue.splice(idx, 1)
  let insert_idx = compile_job_queue.findIndex((arg0_j) => arg0_j.priority === 'low')
  if (insert_idx === -1)
    compile_job_queue.push(job)
  else
    compile_job_queue.splice(insert_idx, 0, job)
}


/**
 * Pumps queued pyramid compile jobs up to configured compile_concurrency.
 *
 * @param {number} arg0_max_concurrency
 *
 * @returns {void}
 */
function pumpCompileQueue (arg0_max_concurrency: number): void {
  //Convert from parameters
  let max_active = Math.max(1, arg0_max_concurrency)

  //Function body
  for (; compile_queue_active < max_active && compile_job_queue.length > 0; ) {
    let job = compile_job_queue.shift()!
    if (job.signal?.aborted) {
      job.resolve(null)
      continue
    }
    compile_queue_active++
    job.run()
      .then(job.resolve)
      .catch(job.reject)
      .finally(() => {
        compile_queue_active--
        pumpCompileQueue(max_active)
      })
  }
}


/**
 * Races an async promise against an optional AbortSignal without mutating the shared in-flight promise.
 *
 * @param {Promise<T>} arg0_promise
 * @param {AbortSignal} [arg1_signal]
 *
 * @returns {Promise<T | null>}
 */
export function raceWithAbort<T> (arg0_promise: Promise<T>, arg1_signal?: AbortSignal): Promise<T | null> {
  //Convert from parameters
  let promise = arg0_promise
  let signal = arg1_signal

  //Guard clauses
  if (!signal)
    return promise
  if (signal.aborted)
    return Promise.resolve(null)

  //Return statement
  return new Promise<T | null>((resolve, reject) => {
    let on_abort = () => {
      resolve(null)
    }
    signal.addEventListener('abort', on_abort, { once: true })
    promise.then(
      (arg0_val) => {
        signal.removeEventListener('abort', on_abort)
        resolve(arg0_val)
      },
      (arg0_err) => {
        signal.removeEventListener('abort', on_abort)
        reject(arg0_err)
      }
    )
  })
}


/**
 * Creates a supervised pyramid worker slot with permanent error/exit eviction listeners
 * so idle worker errors never crash the host process and dead slots are never reused.
 *
 * @param {URL} arg0_worker_url
 *
 * @returns {PoolSlot}
 */
function createPyramidWorkerSlot (arg0_worker_url: URL): PoolSlot {
  //Convert from parameters
  let worker_url = arg0_worker_url

  //Declare local instance variables
  let w = new Worker(worker_url)
  let slot: PoolSlot = {
    active_reject: null,
    busy: false,
    dead: false,
    worker: w,
  }

  //Function body
  if (typeof w.unref === 'function')
    w.unref()

  let evictDeadSlot = (arg0_reason: string) => {
    if (slot.dead)
      return
    slot.dead = true
    let idx = pool_slots.indexOf(slot)
    if (idx !== -1)
      pool_slots.splice(idx, 1)
    let reject_active = slot.active_reject
    slot.active_reject = null
    slot.busy = false
    if (reject_active)
      reject_active(new Error(arg0_reason))
    pumpSlotWaiters()
  }

  w.on('error', (arg0_err) => {
    console.warn('[RasterPyramidPool] Worker thread error; evicting slot:', arg0_err)
    evictDeadSlot(String(arg0_err))
  })
  w.on('exit', (arg0_code) => {
    evictDeadSlot(`Worker thread exited with code ${arg0_code}`)
  })

  //Return statement
  return slot
}


/**
 * Dispatches queued worker waiters synchronously, setting `slot.busy = true` before handing off
 * to eliminate concurrent double-dispatch races.
 *
 * @returns {void}
 */
function pumpSlotWaiters (): void {
  //Function body
  for (; slot_waiters.length > 0; ) {
    let free = pool_slots.find((arg0_s) => !arg0_s.busy && !arg0_s.dead)
    if (!free) {
      let next_peek = slot_waiters[0]
      if (pool_slots.length < next_peek.max_workers) {
        free = createPyramidWorkerSlot(next_peek.worker_url)
        pool_slots.push(free)
      } else {
        break
      }
    }
    let waiter = slot_waiters.shift()!
    free.busy = true
    waiter.resolve(free)
  }
}


/**
 * Schedules a pyramid compilation task onto an idle worker thread from the auto-scaling pool.
 *
 * @param {PyramidCompileTask} arg0_task
 * @param {number} arg1_max_workers
 *
 * @returns {Promise<PyramidCompileResult>}
 */
export async function runWorkerPyramidTaskAsync (
  arg0_task: PyramidCompileTask,
  arg1_max_workers: number
): Promise<PyramidCompileResult> {
  //Convert from parameters
  let max_workers = Math.max(1, arg1_max_workers)
  let task = arg0_task

  //Declare local instance variables
  let worker_url = new URL('./raster_pyramid_worker.ts', import.meta.url)

  //Function body
  if (pool_idle_timer) {
    clearTimeout(pool_idle_timer)
    pool_idle_timer = null
  }

  let slot = pool_slots.find((arg0_s) => !arg0_s.busy && !arg0_s.dead)
  if (!slot && pool_slots.length < max_workers) {
    slot = createPyramidWorkerSlot(worker_url)
    pool_slots.push(slot)
  }

  if (slot) {
    slot.busy = true
  } else {
    let acquired = await new Promise<PoolSlot | null>((arg0_resolve) => {
      slot_waiters.push({ max_workers, resolve: arg0_resolve, worker_url })
    })
    if (!acquired)
      return { error: 'Pyramid worker pool shut down', mask_mtime_ms: 0, ok: false, source_mtime_ms: 0 }
    slot = acquired
  }

  try {
    //Return statement
    return await new Promise<PyramidCompileResult>((arg0_resolve) => {
      let settled = false
      let settle = (arg0_res: PyramidCompileResult) => {
        if (settled)
          return
        settled = true
        slot!.active_reject = null
        slot!.worker.removeListener('message', on_msg)
        arg0_resolve(arg0_res)
      }
      let on_msg = (arg0_res: PyramidCompileResult) => {
        settle(arg0_res)
      }
      slot!.active_reject = (arg0_err: Error) => {
        settle({ error: arg0_err.message, mask_mtime_ms: 0, ok: false, source_mtime_ms: 0 })
      }
      if (slot!.dead) {
        settle({ error: 'Worker slot closed before dispatch', mask_mtime_ms: 0, ok: false, source_mtime_ms: 0 })
        return
      }
      slot!.worker.once('message', on_msg)
      try {
        slot!.worker.postMessage(task)
      } catch (arg0_post_err) {
        settle({ error: String(arg0_post_err), mask_mtime_ms: 0, ok: false, source_mtime_ms: 0 })
      }
    })
  } finally {
    if (!slot.dead) {
      slot.busy = false
      pumpSlotWaiters()
    }
    if (!pool_slots.some((arg0_s) => arg0_s.busy) && slot_waiters.length === 0) {
      if (pool_idle_timer)
        clearTimeout(pool_idle_timer)
      pool_idle_timer = setTimeout(() => {
        if (!pool_slots.some((arg0_s) => arg0_s.busy) && slot_waiters.length === 0)
          void shutdownRasterPyramidWorkersAsync()
      }, 30000)
      if (typeof pool_idle_timer.unref === 'function')
        pool_idle_timer.unref()
    }
  }
}


/**
 * Terminates all idle or active raster pyramid worker threads.
 *
 * @returns {Promise<void>}
 */
export async function shutdownRasterPyramidWorkersAsync (): Promise<void> {
  //Function body
  if (pool_idle_timer) {
    clearTimeout(pool_idle_timer)
    pool_idle_timer = null
  }
  let pending_waiters = slot_waiters
  slot_waiters = []
  for (let i = 0; i < pending_waiters.length; i++)
    pending_waiters[i].resolve(null)

  let to_close = pool_slots
  pool_slots = []
  for (let i = 0; i < to_close.length; i++) {
    let s = to_close[i]
    s.dead = true
    if (s.active_reject) {
      let rej = s.active_reject
      s.active_reject = null
      rej(new Error('Pyramid worker pool shut down'))
    }
  }
  await Promise.all(to_close.map((arg0_s) => arg0_s.worker.terminate().catch(() => {})))
}
