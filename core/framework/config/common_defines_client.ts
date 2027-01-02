/**
 * Client-side loader for `common/defines/common_defines.json5`.
 *
 * Imports common defines via Vite's `?raw` pipeline and synchronises the
 * permitted video render TCP port into `video_render_port_guard`, keeping it
 * up to date on configuration hot-reload.
 *
 * @module core/framework/config/common_defines_client
 */

import JSON5 from 'json5'
import { onConfigUpdate } from './config_hot_reload'
import {
  DEFAULT_VIDEO_RENDER_PORT,
  setConfiguredVideoRenderPort,
} from '@framework/video_render/video_render_port_guard.ts'
import rawCommonDefines from '../../../common/defines/common_defines.json5?raw'

declare global {
  interface Window {
    __DATAVIEW_VIDEO_RENDER_ALLOWED__?: boolean
  }
}

export interface ClientCommonDefinesConfig {
  port: number
  video_render_port: number
}

let DEFAULT_CLIENT_COMMON_DEFINES: ClientCommonDefinesConfig = {
  port: 15000,
  video_render_port: DEFAULT_VIDEO_RENDER_PORT,
}


/**
 * Normalises a raw `common_defines.json5` object into valid TCP port numbers.
 *
 * @param {any} arg0_raw
 *
 * @returns {ClientCommonDefinesConfig}
 */
function normaliseCommonDefines (arg0_raw: any): ClientCommonDefinesConfig {
  //Convert from parameters
  let raw = (arg0_raw && typeof arg0_raw === 'object') ? arg0_raw : {}

  //Declare local instance variables
  let parsed_port = Number(raw.port)
  let parsed_render_port = Number(raw.video_render_port)
  let port = (Number.isInteger(parsed_port) && parsed_port >= 1 && parsed_port <= 65535)
    ? parsed_port
    : DEFAULT_CLIENT_COMMON_DEFINES.port
  let video_render_port = (Number.isInteger(parsed_render_port) && parsed_render_port >= 1 && parsed_render_port <= 65535)
    ? parsed_render_port
    : DEFAULT_CLIENT_COMMON_DEFINES.video_render_port

  //Return statement
  return {
    port,
    video_render_port,
  }
}


let parsed_initial_defines: ClientCommonDefinesConfig = DEFAULT_CLIENT_COMMON_DEFINES

try {
  parsed_initial_defines = normaliseCommonDefines(JSON5.parse(rawCommonDefines))
} catch (arg0_err) {
  console.error('[CommonDefinesClient] Failed parsing common/defines/common_defines.json5:', arg0_err)
}

export let COMMON_DEFINES_CLIENT: ClientCommonDefinesConfig = parsed_initial_defines

setConfiguredVideoRenderPort(COMMON_DEFINES_CLIENT.video_render_port)

onConfigUpdate('common_defines', (arg0_next_config) => {
  if (arg0_next_config && typeof arg0_next_config === 'object') {
    COMMON_DEFINES_CLIENT = normaliseCommonDefines(arg0_next_config)
    setConfiguredVideoRenderPort(COMMON_DEFINES_CLIENT.video_render_port)
  }
})
