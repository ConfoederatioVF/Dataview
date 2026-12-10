import fs from 'fs'
import { parentPort } from 'worker_threads'
import { decodeAndDownsamplePngBuffer } from './raster_png_fast_decode.ts'

export interface CubeDecodeTask {
  dst_h: number
  dst_w: number
  file_path: string
  idx: number
  method: 'average' | 'sum'
}

export interface CubeDecodeResult {
  data?: Float32Array
  error?: string
  global_sum: number
  idx: number
  mtime_ms: number
  ok: boolean
}

if (parentPort) {
  parentPort.on('message', (arg0_task: CubeDecodeTask) => {
    //Convert from parameters
    let task = arg0_task

    //Function body
    try {
      let st = fs.statSync(task.file_path)
      let buf = fs.readFileSync(task.file_path)
      let decoded = decodeAndDownsamplePngBuffer(buf, task.dst_w, task.dst_h, task.method)
      let msg: CubeDecodeResult = {
        data: decoded.data,
        global_sum: decoded.global_sum,
        idx: task.idx,
        mtime_ms: st.mtimeMs,
        ok: true,
      }
      parentPort!.postMessage(msg, [decoded.data.buffer as ArrayBuffer])
    } catch (arg0_err) {
      let msg: CubeDecodeResult = {
        error: String(arg0_err),
        global_sum: 0,
        idx: task.idx,
        mtime_ms: 0,
        ok: false,
      }
      parentPort!.postMessage(msg)
    }
  })
}
