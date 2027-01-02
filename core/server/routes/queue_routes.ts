/**
 * Public visitor HTTP endpoints for the Dataview load-management queue system (`/api/queue/*`).
 *
 * Always exempt from the queue gate itself so waiting-room tabs can poll status,
 * admitted clients can keep their slot alive, and visitors can leave cleanly.
 *
 * Endpoints:
 * - `GET  /api/queue/status`
 * - `POST /api/queue/heartbeat`
 * - `POST /api/queue/leave`
 *
 * @module core/server/routes/queue_routes
 */

import type { IncomingMessage, ServerResponse } from 'http'
import { loadServerAuthConfig } from '../auth_config_loader.ts'
import { getQueueManager } from '../queue_manager.ts'
import { readJsonBodyAsync, sendAuthJson, verifySameOriginCsrf } from './auth_route_utils.ts'

export interface QueueRouteContext {
  config_dir: string
  pathname: string
  query: Record<string, string | string[] | undefined>
  req: IncomingMessage
  res: ServerResponse
  root_dir: string
}


/**
 * Handles all `/api/queue/*` HTTP requests.
 *
 * @param {QueueRouteContext} arg0_context
 *
 * @returns {void}
 */
export function handleQueueRoute (arg0_context: QueueRouteContext): void {
  //Convert from parameters
  let context = arg0_context

  //Function body
  void handleQueueRouteAsync(context).catch((arg0_err) => {
    console.error('[QueueRoutes] Unhandled async error:', arg0_err)
    sendAuthJson(context.res, 500, { code: 'INTERNAL_ERROR', error: 'Internal queue error.' })
  })
}


/**
 * Asynchronous dispatcher for `/api/queue/*` routes.
 *
 * @param {QueueRouteContext} arg0_context
 *
 * @returns {Promise<void>}
 */
async function handleQueueRouteAsync (arg0_context: QueueRouteContext): Promise<void> {
  //Convert from parameters
  let context = arg0_context
  let config_dir = context.config_dir
  let pathname = context.pathname
  let query = context.query
  let req = context.req
  let res = context.res
  let root_dir = context.root_dir

  //Declare local instance variables
  let manager = getQueueManager(root_dir, config_dir)
  let norm_path = pathname.startsWith('/api/') ? pathname.slice(4) : pathname

  //Function body
  //1. GET /api/queue/status (waiting-room status poller & admission check)
  if (norm_path === '/queue/status' && (req.method === 'GET' || req.method === 'HEAD')) {
    let raw_target = Array.isArray(query.target) ? query.target[0] : query.target
    let eval_res = manager.evaluateRequest(req, res, {
      auto_enqueue: true,
      count_request: false,
      target_path: raw_target || '/',
    })
    if (req.method === 'HEAD') {
      res.statusCode = 200
      res.setHeader('Cache-Control', 'no-store, private')
      res.end()
      return
    }
    sendAuthJson(res, 200, {
      ok: true,
      queue: eval_res.public_status,
    })
    return
  }

  //2. POST /api/queue/heartbeat (active SPA slot keepalive & eviction check)
  if (norm_path === '/queue/heartbeat' && req.method === 'POST') {
    let auth_cfg = loadServerAuthConfig(config_dir, root_dir)
    if (!verifySameOriginCsrf(req, auth_cfg)) {
      sendAuthJson(res, 403, { code: 'CSRF_REJECTED', error: 'Cross-origin request rejected.' })
      return
    }
    let body = await readJsonBodyAsync(req)
    let raw_target = (body.ok && body.payload && typeof body.payload.target_path === 'string')
      ? body.payload.target_path
      : '/'
    let eval_res = manager.evaluateRequest(req, res, {
      auto_enqueue: true,
      count_request: false,
      target_path: raw_target,
    })
    sendAuthJson(res, 200, {
      ok: true,
      queue: eval_res.public_status,
    })
    return
  }

  //3. POST /api/queue/leave (voluntarily leave waiting queue or release slot)
  if (norm_path === '/queue/leave' && req.method === 'POST') {
    let auth_cfg = loadServerAuthConfig(config_dir, root_dir)
    if (!verifySameOriginCsrf(req, auth_cfg)) {
      sendAuthJson(res, 403, { code: 'CSRF_REJECTED', error: 'Cross-origin request rejected.' })
      return
    }
    let body = await readJsonBodyAsync(req)
    let release_active = Boolean(body.ok && body.payload && body.payload.release_active === true)
    let leave_res = manager.leaveQueue(req, res, release_active)
    sendAuthJson(res, 200, {
      ok: true,
      removed: leave_res.removed,
    })
    return
  }

  sendAuthJson(res, 404, { code: 'NOT_FOUND', error: 'Unknown queue route.' })
}
