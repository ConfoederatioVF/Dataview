/**
 * Zero-allocation pixel-presence checks, direct O(1) pixel reads, and accurate memory accounting
 * for `DecodedRaster` instances (including lazy-materialised `DVTP1` timelapse packs and `DVRS v2`
 * striped rasters).
 *
 * Prevents accidental invocations of the lazy `.data` / `.rawUint8Data` getters (which otherwise
 * allocate 37,3 MB `Float32Array` / 9,3 MB `Uint8Array` buffers per frame on the main thread).
 *
 * @module core/framework/geopng/raster_pixel_utils
 */

import type { DecodedRaster } from './types.ts'


/**
 * Returns the already-materialised own `Float32Array` on `arg0_raster.data` without invoking any lazy getter.
 *
 * @param {DecodedRaster | null | undefined} arg0_raster
 *
 * @returns {Float32Array | null}
 */
export function getMaterialisedRasterData (arg0_raster: DecodedRaster | null | undefined): Float32Array | null {
  //Convert from parameters
  let raster = arg0_raster

  //Guard clauses
  if (!raster)
    return null

  //Declare local instance variables
  let desc = Object.getOwnPropertyDescriptor(raster, 'data')

  //Function body
  if (desc && 'value' in desc && desc.value instanceof Float32Array)
    return desc.value

  //Return statement
  return null
}


/**
 * Returns the already-materialised own `Uint8Array` on `arg0_raster.rawUint8Data` without invoking any lazy getter.
 *
 * @param {DecodedRaster | null | undefined} arg0_raster
 *
 * @returns {Uint8Array | null}
 */
export function getMaterialisedRasterUint8 (arg0_raster: DecodedRaster | null | undefined): Uint8Array | null {
  //Convert from parameters
  let raster = arg0_raster

  //Guard clauses
  if (!raster)
    return null

  //Declare local instance variables
  let desc = Object.getOwnPropertyDescriptor(raster, 'rawUint8Data')

  //Function body
  if (desc && 'value' in desc && desc.value instanceof Uint8Array)
    return desc.value

  //Return statement
  return null
}


/**
 * Returns whether `arg0_raster` carries usable pixel data (striped, GPU-delta, pre-uploaded texture,
 * or materialised `Float32Array`) WITHOUT triggering lazy `.data` allocation.
 *
 * @param {DecodedRaster | null | undefined} arg0_raster
 *
 * @returns {boolean}
 */
export function hasRasterPixelData (arg0_raster: DecodedRaster | null | undefined): arg0_raster is DecodedRaster {
  //Convert from parameters
  let raster = arg0_raster

  //Guard clauses
  if (!raster || raster.width <= 0 || raster.height <= 0)
    return false

  //Function body
  if (raster.stripeViews && raster.stripeViews.length > 0)
    return true
  if (raster.deltaStripeViews && raster.deltaStripeViews.length > 0)
    return true
  if (raster.deltaRg8Data && raster.deltaRg8Data.byteLength > 0)
    return true
  if (raster.deltaIsIdentity && raster.deltaBaseRaster)
    return hasRasterPixelData(raster.deltaBaseRaster)
  if (raster.gpuPreUploadedTexture)
    return true
  if (getMaterialisedRasterUint8(raster))
    return true

  //Return statement
  return getMaterialisedRasterData(raster) !== null
}


/**
 * Reads a single numeric pixel value at `(arg1_x, arg2_y)` directly from striped, GPU-delta, or
 * materialised buffers in O(1) time with ZERO `ArrayBuffer` allocations.
 *
 * @param {DecodedRaster | null | undefined} arg0_raster
 * @param {number} arg1_x
 * @param {number} arg2_y
 *
 * @returns {number}
 */
export function readRasterPixelDirect (
  arg0_raster: DecodedRaster | null | undefined,
  arg1_x: number,
  arg2_y: number
): number {
  //Convert from parameters
  let px = arg1_x | 0
  let py = arg2_y | 0
  let raster = arg0_raster

  //Guard clauses
  if (!raster || raster.width <= 0 || raster.height <= 0)
    return NaN
  if (px < 0 || py < 0 || px >= raster.width || py >= raster.height)
    return NaN

  //Declare local instance variables
  let mat_f32 = getMaterialisedRasterData(raster)
  let w = raster.width

  //Function body
  if (mat_f32)
    return mat_f32[py*w + px]

  if (raster.deltaBaseRaster) {
    let base_val = readRasterPixelDirect(raster.deltaBaseRaster, px, py)
    if (!Number.isFinite(base_val))
      return NaN
    if (raster.deltaIsIdentity)
      return base_val
    if (raster.deltaRg8Data) {
      let di = (py*w + px) << 1
      let u16 = (raster.deltaRg8Data[di] << 8) | raster.deltaRg8Data[di + 1]
      let s16 = u16 >= 32768 ? (u16 - 65536) : u16
      return base_val + s16
    }
    if (raster.deltaStripeViews && raster.deltaStripeViews.length > 0) {
      for (let i = 0; i < raster.deltaStripeViews.length; i++) {
        let sv = raster.deltaStripeViews[i]
        if (py >= sv.y0 && py < sv.y0 + sv.rows) {
          let di = ((py - sv.y0)*w + px) << 1
          let u16 = (sv.rg8[di] << 8) | sv.rg8[di + 1]
          let s16 = u16 >= 32768 ? (u16 - 65536) : u16
          return base_val + s16
        }
      }
    }
    return base_val
  }

  let mat_u8 = getMaterialisedRasterUint8(raster)
  if (mat_u8)
    return mat_u8[py*w + px]

  if (raster.stripeViews && raster.stripeViews.length > 0) {
    for (let i = 0; i < raster.stripeViews.length; i++) {
      let sv = raster.stripeViews[i]
      if (py >= sv.y0 && py < sv.y0 + sv.rows) {
        let off = (py - sv.y0)*w + px
        if (sv.u8)
          return sv.u8[off]
        if (sv.f32)
          return sv.f32[off]
      }
    }
  }

  //Return statement
  return NaN
}


/**
 * Estimates actual CPU `ArrayBuffer` memory held directly by `arg0_raster` in bytes
 * without invoking any lazy `.data` or `.rawUint8Data` getters.
 *
 * @param {DecodedRaster | null | undefined} arg0_raster
 *
 * @returns {number}
 */
export function estimateRasterMemoryBytes (arg0_raster: DecodedRaster | null | undefined): number {
  //Convert from parameters
  let raster = arg0_raster

  //Guard clauses
  if (!raster)
    return 0

  //Declare local instance variables
  let bytes = 0
  let mat_f32 = getMaterialisedRasterData(raster)
  let mat_u8 = getMaterialisedRasterUint8(raster)

  //Function body
  if (mat_f32)
    bytes += mat_f32.byteLength
  if (mat_u8)
    bytes += mat_u8.byteLength
  if (raster.deltaRg8Data)
    bytes += raster.deltaRg8Data.byteLength
  if (raster.stripeViews) {
    for (let i = 0; i < raster.stripeViews.length; i++) {
      let sv = raster.stripeViews[i]
      if (sv?.f32)
        bytes += sv.f32.byteLength
      if (sv?.u8)
        bytes += sv.u8.byteLength
    }
  }
  if (raster.deltaStripeViews) {
    for (let i = 0; i < raster.deltaStripeViews.length; i++) {
      let sv = raster.deltaStripeViews[i]
      if (sv?.rg8)
        bytes += sv.rg8.byteLength
    }
  }

  //Return statement
  return bytes
}
