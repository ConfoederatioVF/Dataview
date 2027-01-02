let DVRS_CODEC_V2_DENSE_DELTA1_DEFLATE = 13
let DVRS_CODEC_V2_DENSE_DELTA2_DEFLATE = 14
let DVRS_CODEC_V2_INT16_DELTA_RG8 = 15
let DVRS_CODEC_V2_RLE_CHANGED_DEFLATE = 12
let DVRS_CODEC_V2_SPARSE_DELTA_DEFLATE = 11
let DVRS_CODEC_V2_UINT8_DEFLATE = 10

interface StripeDecodeJob {
  codec: number
  compBuf: ArrayBuffer
  jobId: number
  rows: number
  stripeIdx: number
  width: number
  y0: number
}

/**
 * Inflates a raw DEFLATE stream using the browser's native C++ SIMD DecompressionStream.
 * When exact output byte length is known, writes directly into a single preallocated buffer (zero double copy).
 *
 * @param {Uint8Array} arg0_compressed
 * @param {number} [arg1_expected_bytes=0]
 *
 * @returns {Promise<Uint8Array>}
 */
async function inflateRawAsync (
  arg0_compressed: Uint8Array,
  arg1_expected_bytes?: number
): Promise<Uint8Array> {
  //Convert from parameters
  let compressed = arg0_compressed
  let expected_bytes = arg1_expected_bytes || 0

  //Declare local instance variables
  let ds = new DecompressionStream('deflate-raw')
  let writer = ds.writable.getWriter()

  //Function body
  void writer.write(compressed as BufferSource)
  void writer.close()

  let reader = ds.readable.getReader()

  if (expected_bytes > 0) {
    let direct_out = new Uint8Array(expected_bytes)
    let write_off = 0
    for (; ; ) {
      let step = await reader.read()
      if (step.done)
        break
      let v = step.value
      if (v && v.byteLength > 0) {
        if (write_off + v.byteLength <= expected_bytes) {
          direct_out.set(v, write_off)
          write_off += v.byteLength
        } else {
          //Fallback grow if inflated stream exceeds hint
          let grown = new Uint8Array(write_off + v.byteLength)
          grown.set(direct_out.subarray(0, write_off), 0)
          grown.set(v, write_off)
          direct_out = grown
          expected_bytes = direct_out.byteLength
          write_off = expected_bytes
        }
      }
    }
    return write_off === direct_out.byteLength ? direct_out : direct_out.subarray(0, write_off)
  }

  let chunks: Uint8Array[] = []
  let total = 0
  for (; ; ) {
    let step = await reader.read()
    if (step.done)
      break
    if (step.value && step.value.byteLength > 0) {
      chunks.push(step.value)
      total += step.value.byteLength
    }
  }

  if (chunks.length === 1)
    return chunks[0]

  let out = new Uint8Array(total)
  let off = 0
  for (let i = 0; i < chunks.length; i++) {
    out.set(chunks[i], off)
    off += chunks[i].byteLength
  }

  //Return statement
  return out
}


/**
 * Decodes an inflated DVRS v2 stripe payload into exact 0-ULP Float32Array or Uint8Array pixels.
 *
 * @param {Uint8Array} arg0_raw
 * @param {number} arg1_width
 * @param {number} arg2_rows
 * @param {number} arg3_codec
 *
 * @returns {{ isU8: boolean; outBuf: ArrayBuffer }}
 */
function decodeInflatedStripe (
  arg0_raw: Uint8Array,
  arg1_width: number,
  arg2_rows: number,
  arg3_codec: number
): { isRg8?: boolean; isU8: boolean; outBuf: ArrayBuffer } {
  //Convert from parameters
  let codec = arg3_codec
  let raw = arg0_raw
  let rows = arg2_rows
  let width = arg1_width

  //Declare local instance variables
  let n = width*rows

  //Function body
  if (codec === DVRS_CODEC_V2_UINT8_DEFLATE) {
    let exact_u8 = (raw.byteOffset === 0 && raw.byteLength === n && raw.buffer.byteLength === n)
      ? raw
      : raw.slice(0, n)
    return { isU8: true, outBuf: exact_u8.buffer as ArrayBuffer }
  }

  if (codec === DVRS_CODEC_V2_INT16_DELTA_RG8) {
    //Un-delta zigzag Int16 high/low byte planes straight into interleaved RG8UNORM Uint8Array (2 bytes/px)
    let out_rg8 = new Uint8Array(n*2)
    let prev = 0
    for (let i = 0; i < n; i++) {
      let zz = (raw[i] << 8) | raw[n + i]
      let d = (zz >>> 1) ^ -(zz & 1)
      let s = (prev + d) | 0
      prev = s
      let u16 = s & 0xffff
      let oi = i << 1
      out_rg8[oi] = u16 >>> 8
      out_rg8[oi + 1] = u16 & 0xff
    }
    return { isRg8: true, isU8: false, outBuf: out_rg8.buffer }
  }

  let out_f32 = new Float32Array(n)
  let out_u32 = new Uint32Array(out_f32.buffer)

  if (codec === DVRS_CODEC_V2_SPARSE_DELTA_DEFLATE) {
    let dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
    let mask_bytes = (Math.ceil(n/8) + 3) & ~3
    let mask_u32 = new Uint32Array(raw.buffer, raw.byteOffset + 4, mask_bytes >>> 2)
    let prev = 0
    let ri = 0
    let v_off = 4 + mask_bytes
    let vn = dv.getUint32(0, true)
    let p1 = v_off + vn
    let p2 = v_off + vn*2
    let p3 = v_off + vn*3

    out_f32.fill(Number.NaN)
    for (let wi = 0; wi < mask_u32.length; wi++) {
      let bits = mask_u32[wi]
      if (bits === 0)
        continue
      let base = wi << 5
      for (; bits !== 0; ) {
        let lsb = bits & -bits
        let idx = base + (31 - Math.clz32(lsb))
        let zz = ((raw[v_off + ri] << 24) | (raw[p1 + ri] << 16) | (raw[p2 + ri] << 8) | raw[p3 + ri]) >>> 0
        ri++
        let d = (zz >>> 1) ^ -(zz & 1)
        let s = (prev + d) | 0
        prev = s
        if (idx < n)
          out_u32[idx] = (s ^ ((~(s >> 31)) | 0x80000000)) >>> 0
        bits ^= lsb
      }
    }
    return { isU8: false, outBuf: out_f32.buffer }
  }

  if (codec === DVRS_CODEC_V2_RLE_CHANGED_DEFLATE) {
    let cur = 0
    let dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
    let mask_bytes = (Math.ceil(n/8) + 3) & ~3
    let mask_u32 = new Uint32Array(raw.buffer, raw.byteOffset + 4, mask_bytes >>> 2)
    let ri = 0
    let v_off = 4 + mask_bytes
    let vn = dv.getUint32(0, true)
    let p1 = v_off + vn
    let p2 = v_off + vn*2
    let p3 = v_off + vn*3

    for (let wi = 0; wi < mask_u32.length; wi++) {
      let bits = mask_u32[wi]
      let base = wi << 5
      let end = Math.min(n, base + 32)
      if (bits === 0) {
        for (let idx = base; idx < end; idx++)
          out_u32[idx] = cur
        continue
      }
      for (let idx = base, bit_mask = 1; idx < end; idx++, bit_mask <<= 1) {
        if ((bits & bit_mask) !== 0) {
          cur = ((raw[v_off + ri] << 24) | (raw[p1 + ri] << 16) | (raw[p2 + ri] << 8) | raw[p3 + ri]) >>> 0
          ri++
        }
        out_u32[idx] = cur
      }
    }
    return { isU8: false, outBuf: out_f32.buffer }
  }

  let n2 = n*2
  let n3 = n*3
  let p1 = 0
  let p2 = 0

  if (codec === DVRS_CODEC_V2_DENSE_DELTA2_DEFLATE) {
    for (let i = 0; i < n; i++) {
      let zz = (raw[i] << 24) | (raw[n + i] << 16) | (raw[n2 + i] << 8) | raw[n3 + i]
      let d = (zz >>> 1) ^ -(zz & 1)
      let s = ((p1 << 1) - p2 + d) | 0
      p2 = p1
      p1 = s
      out_u32[i] = (s ^ ((~(s >> 31)) | 0x80000000)) >>> 0
    }
  } else {
    for (let i = 0; i < n; i++) {
      let zz = (raw[i] << 24) | (raw[n + i] << 16) | (raw[n2 + i] << 8) | raw[n3 + i]
      let d = (zz >>> 1) ^ -(zz & 1)
      let s = (p1 + d) | 0
      p1 = s
      out_u32[i] = (s ^ ((~(s >> 31)) | 0x80000000)) >>> 0
    }
  }

  //Return statement
  return { isU8: false, outBuf: out_f32.buffer }
}


self.onmessage = async (arg0_ev: MessageEvent<StripeDecodeJob | { ping: true }>) => {
  let msg = arg0_ev.data
  if ((msg as any).ping) {
    ;(self as any).postMessage({ pong: true })
    return
  }

  let job = msg as StripeDecodeJob
  try {
    let n = job.width*job.rows
    let expected_raw =
      job.codec === DVRS_CODEC_V2_UINT8_DEFLATE
        ? n
        : (job.codec === DVRS_CODEC_V2_INT16_DELTA_RG8
          ? n*2
          : (job.codec === DVRS_CODEC_V2_DENSE_DELTA1_DEFLATE || job.codec === DVRS_CODEC_V2_DENSE_DELTA2_DEFLATE
            ? n*4
            : 0))
    let raw = await inflateRawAsync(new Uint8Array(job.compBuf), expected_raw)
    let decoded = decodeInflatedStripe(raw, job.width, job.rows, job.codec)
    ;(self as any).postMessage(
      {
        isRg8: Boolean(decoded.isRg8),
        isU8: decoded.isU8,
        jobId: job.jobId,
        ok: true,
        outBuf: decoded.outBuf,
        rows: job.rows,
        stripeIdx: job.stripeIdx,
        width: job.width,
        y0: job.y0,
      },
      [decoded.outBuf]
    )
  } catch (arg0_err) {
    ;(self as any).postMessage({
      error: arg0_err instanceof Error ? arg0_err.message : String(arg0_err),
      jobId: job.jobId,
      ok: false,
      stripeIdx: job.stripeIdx,
    })
  }
}
