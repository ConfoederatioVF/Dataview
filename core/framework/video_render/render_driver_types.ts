/**
 * Shared client/server types for the deterministic 4K regional video rendering driver,
 * GPU frame compositor, and binary hardware encoder backends.
 *
 * @module core/framework/video_render/render_driver_types
 */

export type RenderEncoderBackendId = 'webcodecs-nvenc' | 'webgl-nv12-ffmpeg'
export type RenderVideoCodec = 'av1' | 'h264' | 'hevc'

export interface RenderCountdownState {
  remainingSec: number | null
  totalSec: number
}

export interface OverlayWindowDrawHandle {
  canvas: HTMLCanvasElement
  getContainerRect: () => DOMRect | null
  isReady: () => boolean
  redrawAtYear: (arg0_year: number) => boolean
  windowId: string
}

export interface RenderDriverDiagnostics {
  basemapReady: boolean
  borderValidFromTs: number | null
  borderValidUntilTs: number | null
  borderYear: number | null
  bordersReady: boolean
  deckRenderCount: number
  fontsReady: boolean
  layersLoaded: boolean
  multiRasterReady: boolean
  overlayWindowsCount: number
  overlayWindowsReady: boolean
  stadesterCalculating: boolean
  stadesterRenderedYear: number | null
  timelineYear: number
}

export interface RenderSliceSpec {
  backend: RenderEncoderBackendId
  bitrateBps: number
  codec: RenderVideoCodec
  cq?: number
  dpr: number
  endFrameExclusive: number
  fpsDen: number
  fpsNum: number
  frameReadyTimeoutMs: number
  gopFrames: number
  height: number
  prerollSteps: Array<{
    playbackSpeed: number
    playbackYearsPerSec: number
    year: number
  }>
  sliceId: string
  startFrame: number
  width: number
  wsUrl: string
}

export interface RenderSliceStats {
  backendUsed: RenderEncoderBackendId
  cachedMapFrames: number
  compositeMs: number
  dateDrawMs: number
  encodeMs: number
  fps: number
  mapWaitMs: number
  overlayDrawMs: number
  realtimeMultiplier: number
  skippedIdenticalFrames: number
  sliceId: string
  totalFrames: number
  uniqueMapFrames: number
  wallMs: number
}

export interface RenderEncoderSink {
  backendId: RenderEncoderBackendId
  close: () => Promise<void>
  encodeCanvas: (
    arg0_canvas: HTMLCanvasElement,
    arg1_frame_index: number,
    arg2_is_keyframe: boolean,
    arg3_is_identical_to_prev: boolean
  ) => Promise<void>
  flush: () => Promise<void>
  init: () => Promise<void>
}

export interface RenderSingleFrameResult {
  dataUrl: string
  diagnostics: RenderDriverDiagnostics
  height: number
  renderMs: number
  width: number
}

export interface DataviewRenderDriverApi {
  captureCompositeFrameAtElapsedSec: (
    arg0_elapsed_sec: number,
    arg1_options?: {
      prerollSteps?: Array<{ playbackSpeed: number; playbackYearsPerSec: number; year: number }>
      width?: number
      height?: number
      dpr?: number
    }
  ) => Promise<RenderSingleFrameResult>
  getDiagnostics: () => RenderDriverDiagnostics
  loadSettingsJson: (
    arg0_raw_json: string,
    arg1_options?: { initialYear?: number; skipInitialSeek?: boolean }
  ) => Promise<{
    compiledSegmentCount: number
    ok: boolean
    totalDurationSec: number
  }>
  renderSlice: (arg0_spec: RenderSliceSpec) => Promise<RenderSliceStats>
  seekToElapsedSec: (arg0_elapsed_sec: number) => Promise<RenderDriverDiagnostics>
}

//Binary WebSocket frame protocol opcodes shared between browser encoder and Node frame server
export let RENDER_WS_OP_ENCODED_CHUNK = 0x01
export let RENDER_WS_OP_NV12_RAW = 0x02
export let RENDER_WS_OP_NV12_REPEAT = 0x03
export let RENDER_WS_OP_END_STREAM = 0x04
export let RENDER_WS_OP_ACK_DONE = 0x10
export let RENDER_WS_OP_CREDIT = 0x11
export let RENDER_WS_OP_ERROR = 0x12

