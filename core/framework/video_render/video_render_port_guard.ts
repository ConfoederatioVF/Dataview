/**
 * Isomorphic TCP port access guard for Dataview URL-based video render pathways
 * (`?render_driver=1`, `?export_mode=1`, and `/api/export/*`).
 *
 * Contains zero Node.js `fs`, DOM `window` type, or Vite `?raw` dependencies so both
 * server middleware (`tsconfig.node.json`), CLI render orchestrators, and browser
 * React hooks (`tsconfig.app.json`) enforce the exact same port gate.
 *
 * @module core/framework/video_render/video_render_port_guard
 */

export let DEFAULT_VIDEO_RENDER_PORT = 15001

let configured_video_render_port = DEFAULT_VIDEO_RENDER_PORT


/**
 * Extracts the effective TCP port from an absolute HTTP/HTTPS/WS/WSS URL string.
 *
 * @param {string} arg0_url
 *
 * @returns {number | null}
 */
export function extractPortFromUrl (arg0_url: string): number | null {
  //Convert from parameters
  let raw_url = String(arg0_url || '').trim()

  //Guard clauses
  if (!raw_url)
    return null

  //Function body
  try {
    let parsed = new URL(raw_url)
    if (parsed.port) {
      let explicit_port = Number(parsed.port)
      if (Number.isInteger(explicit_port) && explicit_port >= 1 && explicit_port <= 65535)
        return explicit_port
      return null
    }
    if (parsed.protocol === 'http:' || parsed.protocol === 'ws:')
      return 80
    if (parsed.protocol === 'https:' || parsed.protocol === 'wss:')
      return 443
  } catch {
    return null
  }

  //Return statement
  return null
}


/**
 * Returns the configured TCP port required to allow URL-based video render pathways.
 *
 * @returns {number}
 */
export function getConfiguredVideoRenderPort (): number {
  //Return statement
  return configured_video_render_port
}


/**
 * Returns whether the `?export_mode=1` headless video export URL flag is active and permitted on the current port.
 *
 * @param {string} [arg0_search]
 * @param {number} [arg1_required_port]
 *
 * @returns {boolean}
 */
export function isHeadlessExportActiveInBrowser (
  arg0_search?: string,
  arg1_required_port?: number
): boolean {
  //Convert from parameters
  let search = arg0_search
  let required_port = arg1_required_port

  //Return statement
  return isVideoRenderQueryFlagActiveInBrowser('export_mode', search, required_port)
}


/**
 * Returns whether the `?render_driver=1` regional video render URL flag is active and permitted on the current port.
 *
 * @param {string} [arg0_search]
 * @param {number} [arg1_required_port]
 *
 * @returns {boolean}
 */
export function isRenderDriverActiveInBrowser (
  arg0_search?: string,
  arg1_required_port?: number
): boolean {
  //Convert from parameters
  let search = arg0_search
  let required_port = arg1_required_port

  //Return statement
  return isVideoRenderQueryFlagActiveInBrowser('render_driver', search, required_port)
}


/**
 * Returns whether the current browser context is served on the permitted video render port (15001)
 * and has not been explicitly disallowed by server-injected boot state.
 *
 * @param {number} [arg0_required_port]
 *
 * @returns {boolean}
 */
export function isVideoRenderAllowedInBrowser (arg0_required_port?: number): boolean {
  //Convert from parameters
  let required_port = arg0_required_port !== undefined ? arg0_required_port : configured_video_render_port

  //Declare local instance variables
  let win_obj = (globalThis as any).window

  //Guard clauses
  if (!win_obj || !win_obj.location)
    return false
  if (win_obj.__DATAVIEW_VIDEO_RENDER_ALLOWED__ === false)
    return false

  //Declare local instance variables
  let raw_port = String(win_obj.location.port || '').trim()

  //Return statement
  return isVideoRenderPort(raw_port, required_port)
}


/**
 * Checks whether a numeric or string port matches the required video render TCP port (default 15001).
 *
 * @param {number | string | null | undefined} arg0_port
 * @param {number} [arg1_required_port]
 *
 * @returns {boolean}
 */
export function isVideoRenderPort (
  arg0_port: number | string | null | undefined,
  arg1_required_port?: number
): boolean {
  //Convert from parameters
  let port = arg0_port
  let required_port = arg1_required_port !== undefined ? arg1_required_port : configured_video_render_port

  //Guard clauses
  if (port === null || port === undefined || port === '')
    return false

  //Declare local instance variables
  let parsed_port = typeof port === 'number' ? port : Number(String(port).trim())

  //Return statement
  return Number.isInteger(parsed_port) && parsed_port >= 1 && parsed_port <= 65535 && parsed_port === required_port
}


/**
 * Returns whether a specific video render URL query flag (`=1`) is active and permitted on the current browser port.
 *
 * @param {string} arg0_param_key
 * @param {string} [arg1_search]
 * @param {number} [arg2_required_port]
 *
 * @returns {boolean}
 */
function isVideoRenderQueryFlagActiveInBrowser (
  arg0_param_key: string,
  arg1_search?: string,
  arg2_required_port?: number
): boolean {
  //Convert from parameters
  let param_key = arg0_param_key
  let search = arg1_search
  let required_port = arg2_required_port

  //Guard clauses
  if (!isVideoRenderAllowedInBrowser(required_port))
    return false

  //Declare local instance variables
  let win_obj = (globalThis as any).window
  let effective_search = search !== undefined ? search : String(win_obj?.location?.search || '')
  let params = new URLSearchParams(effective_search.startsWith('?') ? effective_search.slice(1) : effective_search)

  //Return statement
  return params.get(param_key) === '1'
}


/**
 * Resolves the actual TCP listening port handling an incoming HTTP request, preferring
 * the live socket `localPort` so spoofed `Host` headers cannot bypass port checks.
 *
 * @param {{ socket?: { localPort?: number } } | null | undefined} arg0_req
 * @param {() => string} arg1_get_local_origin
 *
 * @returns {number | null}
 */
export function resolveRequestServerPort (
  arg0_req: { socket?: { localPort?: number } } | null | undefined,
  arg1_get_local_origin: () => string
): number | null {
  //Convert from parameters
  let req = arg0_req
  let get_local_origin = arg1_get_local_origin

  //Declare local instance variables
  let socket_port = req?.socket?.localPort

  //Guard clauses
  if (typeof socket_port === 'number' && Number.isInteger(socket_port) && socket_port >= 1 && socket_port <= 65535)
    return socket_port

  //Return statement
  return extractPortFromUrl(get_local_origin())
}


/**
 * Updates the runtime-configured video render TCP port from `common/defines/common_defines.json5`.
 *
 * @param {number} arg0_port
 *
 * @returns {void}
 */
export function setConfiguredVideoRenderPort (arg0_port: number): void {
  //Convert from parameters
  let port = Number(arg0_port)

  //Guard clauses
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error('[VideoRenderPortGuard] Invalid video render port:', arg0_port)
    return
  }

  //Function body
  configured_video_render_port = port
}
