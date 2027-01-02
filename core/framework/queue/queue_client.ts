/**
 * Client-side HTTP wrappers and event bus for the Dataview load-management queue (`/api/queue/*`).
 *
 * @module core/framework/queue/queue_client
 */

import type { QueuePublicStatus } from '@framework/config/queue_types.ts'

export type { QueuePublicStatus }

let queue_admitted_listeners = new Set<() => void>()
let queue_listeners = new Set<(arg0_status: QueuePublicStatus) => void>()


/**
 * Fetches the visitor's current admission/queue status from `/api/queue/status`.
 *
 * @param {string} [arg0_target_path]
 *
 * @returns {Promise<{ ok: boolean; queue?: QueuePublicStatus }>}
 */
export async function fetchQueueStatusAsync (
  arg0_target_path?: string
): Promise<{ ok: boolean; queue?: QueuePublicStatus }> {
  //Convert from parameters
  let target_path = arg0_target_path || (typeof window !== 'undefined' ? `${window.location.pathname}${window.location.search}` : '/')

  //Function body
  try {
    let response = await fetch(`/api/queue/status?target=${encodeURIComponent(target_path)}`, {
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      method: 'GET',
    })
    if (!response.ok)
      return { ok: false }
    let parsed = (await response.json()) as { ok?: boolean; queue?: QueuePublicStatus }
    return {
      ok: Boolean(parsed.ok && parsed.queue),
      queue: parsed.queue,
    }
  } catch {
    return { ok: false }
  }
}


/**
 * Leaves the waiting queue (and optionally releases an active slot) cleanly.
 *
 * @param {boolean} [arg0_release_active]
 *
 * @returns {Promise<{ ok: boolean; removed?: boolean }>}
 */
export async function leaveQueueAsync (
  arg0_release_active?: boolean
): Promise<{ ok: boolean; removed?: boolean }> {
  //Convert from parameters
  let release_active = Boolean(arg0_release_active)

  //Function body
  try {
    let response = await fetch('/api/queue/leave', {
      body: JSON.stringify({ release_active: release_active }),
      cache: 'no-store',
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      method: 'POST',
    })
    if (!response.ok)
      return { ok: false }
    let parsed = (await response.json()) as { ok?: boolean; removed?: boolean }
    return { ok: Boolean(parsed.ok), removed: Boolean(parsed.removed) }
  } catch {
    return { ok: false }
  }
}


/**
 * Dispatches an admission notification when a previously held queue overlay clears
 * so active mapmodes can automatically retry fetches interrupted by HTTP 503.
 *
 * @returns {void}
 */
export function notifyQueueAdmitted (): void {
  //Function body
  queue_admitted_listeners.forEach((arg0_fn) => {
    try {
      arg0_fn()
    } catch {}
  })
}


/**
 * Dispatches a `QueuePublicStatus` payload to subscribed in-app queue overlays (e.g. on HTTP 503 `QUEUE_REQUIRED`).
 *
 * @param {QueuePublicStatus} arg0_status
 *
 * @returns {void}
 */
export function notifyQueueRequired (arg0_status: QueuePublicStatus): void {
  //Convert from parameters
  let status = arg0_status

  //Function body
  queue_listeners.forEach((arg0_fn) => {
    try {
      arg0_fn(status)
    } catch {}
  })
}


/**
 * Sends a lightweight keepalive heartbeat to `/api/queue/heartbeat` for an active SPA visitor.
 *
 * @param {string} [arg0_target_path]
 *
 * @returns {Promise<{ ok: boolean; queue?: QueuePublicStatus }>}
 */
export async function sendQueueHeartbeatAsync (
  arg0_target_path?: string
): Promise<{ ok: boolean; queue?: QueuePublicStatus }> {
  //Convert from parameters
  let target_path = arg0_target_path || (typeof window !== 'undefined' ? `${window.location.pathname}${window.location.search}` : '/')

  //Function body
  try {
    let response = await fetch('/api/queue/heartbeat', {
      body: JSON.stringify({ target_path: target_path }),
      cache: 'no-store',
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      method: 'POST',
    })
    if (!response.ok)
      return { ok: false }
    let parsed = (await response.json()) as { ok?: boolean; queue?: QueuePublicStatus }
    return {
      ok: Boolean(parsed.ok && parsed.queue),
      queue: parsed.queue,
    }
  } catch {
    return { ok: false }
  }
}


/**
 * Subscribes to queue admission recovery notifications (fired when a held session is admitted)
 * and returns an unsubscribe handle.
 *
 * @param {() => void} arg0_listener
 *
 * @returns {() => void}
 */
export function subscribeQueueAdmitted (
  arg0_listener: () => void
): () => void {
  //Convert from parameters
  let listener = arg0_listener

  //Function body
  queue_admitted_listeners.add(listener)

  //Return statement
  return () => {
    queue_admitted_listeners.delete(listener)
  }
}


/**
 * Subscribes to out-of-band queue gating notifications and returns an unsubscribe handle.
 *
 * @param {(arg0_status: QueuePublicStatus) => void} arg0_listener
 *
 * @returns {() => void}
 */
export function subscribeQueueRequired (
  arg0_listener: (arg0_status: QueuePublicStatus) => void
): () => void {
  //Convert from parameters
  let listener = arg0_listener

  //Function body
  queue_listeners.add(listener)

  //Return statement
  return () => {
    queue_listeners.delete(listener)
  }
}
