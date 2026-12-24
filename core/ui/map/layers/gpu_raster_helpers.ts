import { computeWgs84RowAreaKm2, getPaletteLUT } from '@framework/geopng/palettes.ts'
import type { CountryFeature } from '@framework/geopng/polygon_binning.ts'
import type { ColorPalette } from '@framework/geopng/types.ts'
import type { CategoricalLegendEntry } from '@server/layer_parser.ts'

export type GpuRasterTextureFormat = 'r32float' | 'r8unorm' | 'rg8unorm'

export interface GpuStreamingUploadTarget {
  format: GpuRasterTextureFormat
  gl: WebGL2RenderingContext
  height: number
  is_u8: boolean
  texture: any
  upload_token: number
  width: number
}

interface DoubleBufferedTexturePair {
  a: any
  b: any
  format: GpuRasterTextureFormat
  height: number
  width: number
}

let TEXTURE_USAGE_SAMPLE_COPY_DST = 0x04 | 0x02 //Texture.SAMPLE | Texture.COPY_DST
let active_device_owners = new Set<object>()
let active_displayed_by_slot = new Map<string, any>()
let active_gpu_device: any = null
let active_gpu_device_anon_refs = 0
let cached_palette_rgba_luts = new Map<string, Uint8Array>()
let cached_row_area_f32 = new Map<string, Float32Array>()
let double_buffer_pairs = new Map<string, DoubleBufferedTexturePair>()
let next_upload_token = 1
let texture_upload_tokens = new WeakMap<object, number>()

/**
 * Acquires the inactive back-buffer WebGL2 texture for tear-free incremental stripe uploads,
 * scoped per raster slot so multiple simultaneous rasters (e.g. Holdridge + Elevation) never collide.
 *
 * @param {number} arg0_width
 * @param {number} arg1_height
 * @param {boolean} arg2_is_u8
 * @param {string} [arg3_slot_id='default']
 *
 * @returns {GpuStreamingUploadTarget | null}
 */
export function beginGpuStreamingTarget (
  arg0_width: number,
  arg1_height: number,
  arg2_is_u8_or_format: boolean | GpuRasterTextureFormat,
  arg3_slot_id?: string
): GpuStreamingUploadTarget | null {
  //Convert from parameters
  let format: GpuRasterTextureFormat = typeof arg2_is_u8_or_format === 'string'
    ? arg2_is_u8_or_format
    : (arg2_is_u8_or_format ? 'r8unorm' : 'r32float')
  let height = arg1_height
  let is_u8 = format === 'r8unorm'
  let slot_id = (arg3_slot_id && arg3_slot_id.length > 0) ? arg3_slot_id : 'default'
  let width = arg0_width

  //Guard clauses
  if (!active_gpu_device || width <= 0 || height <= 0)
    return null

  let gl: WebGL2RenderingContext | undefined = active_gpu_device.gl
  if (!gl || typeof gl.texSubImage2D !== 'function')
    return null

  //Declare local instance variables
  let pair = getOrCreateDoubleBufferPair(active_gpu_device, width, height, format, slot_id)

  if (!pair)
    return null

  //Function body
  //Always write into the back buffer that is NOT currently displayed on screen for this slot
  let displayed_for_slot = active_displayed_by_slot.get(slot_id) || null
  let target_tex = (displayed_for_slot === pair.a) ? pair.b : pair.a
  if (!target_tex || !target_tex.handle)
    return null

  let upload_token = ++next_upload_token
  texture_upload_tokens.set(target_tex, upload_token)

  //Return statement
  return {
    format,
    gl,
    height,
    is_u8,
    texture: target_tex,
    upload_token,
    width,
  }
}


/**
 * Builds a 256-entry RGBA8 lookup table for discrete categorical layers, baking optional multi-class inclusion (show only) dimming, exclusion (hide), and non-land opacity into alpha.
 *
 * @param {CategoricalLegendEntry[]} arg0_categories
 * @param {number[] | number | null | undefined} arg1_isolated_ids
 * @param {number} [arg2_non_land_opacity=1]
 * @param {number[] | null | undefined} [arg3_excluded_ids]
 *
 * @returns {Uint8Array}
 */
export function buildCategoricalRgbaLut (
  arg0_categories: CategoricalLegendEntry[],
  arg1_isolated_ids: number[] | number | null | undefined,
  arg2_non_land_opacity?: number,
  arg3_excluded_ids?: number[] | null
): Uint8Array {
  //Convert from parameters
  let categories = arg0_categories || []
  let excluded_raw = arg3_excluded_ids
  let isolated_raw = arg1_isolated_ids
  let non_land_opacity = (arg2_non_land_opacity !== undefined && Number.isFinite(arg2_non_land_opacity))
    ? Math.max(0, Math.min(1, arg2_non_land_opacity))
    : 1

  //Declare local instance variables
  let default_alpha: number
  let excluded_set = new Set<number>()
  let isolated_set = new Set<number>()
  let non_land_alpha = Math.round(non_land_opacity*255)
  let non_land_dim_alpha = Math.round(55*non_land_opacity)
  let rgba = new Uint8Array(256*4)

  //Function body
  if (Array.isArray(isolated_raw)) {
    for (let i = 0; i < isolated_raw.length; i++) {
      if (Number.isFinite(isolated_raw[i]))
        isolated_set.add(Math.trunc(isolated_raw[i]))
    }
  } else if (isolated_raw !== null && isolated_raw !== undefined && Number.isFinite(isolated_raw)) {
    isolated_set.add(Math.trunc(isolated_raw))
  }
  if (Array.isArray(excluded_raw)) {
    for (let i = 0; i < excluded_raw.length; i++) {
      if (Number.isFinite(excluded_raw[i]))
        excluded_set.add(Math.trunc(excluded_raw[i]))
    }
  }

  let has_isolation = isolated_set.size > 0
  if (excluded_set.has(0))
    default_alpha = 0
  else if (has_isolation && !isolated_set.has(0))
    default_alpha = non_land_dim_alpha
  else
    default_alpha = non_land_alpha

  for (let i = 0; i < 256; i++) {
    rgba[i*4 + 0] = 37
    rgba[i*4 + 1] = 47
    rgba[i*4 + 2] = 84
    rgba[i*4 + 3] = default_alpha
  }

  for (let i = 0; i < categories.length; i++) {
    let cat = categories[i]
    let cid = cat.id | 0
    if (cid < 0 || cid > 255)
      continue
    let [r, g, b] = cat.rgb
    let is_excluded = excluded_set.has(cid)
    let is_water = cid === 0
    let is_dimmed = has_isolation && !isolated_set.has(cid)
    let alpha: number
    if (is_excluded)
      alpha = 0
    else if (is_water)
      alpha = is_dimmed ? non_land_dim_alpha : non_land_alpha
    else
      alpha = is_dimmed ? 55 : 255

    rgba[cid*4 + 0] = r
    rgba[cid*4 + 1] = g
    rgba[cid*4 + 2] = b
    rgba[cid*4 + 3] = alpha
  }

  //Return statement
  return rgba
}


/**
 * Rasterises selected country polygons into a compact equirectangular alpha mask canvas for GPU clipping.
 *
 * @param {CountryFeature[]} arg0_countries
 * @param {number} arg1_width
 * @param {number} arg2_height
 *
 * @returns {Uint8Array}
 */
export function buildCountryMaskRgba (
  arg0_countries: CountryFeature[],
  arg1_width: number,
  arg2_height: number
): Uint8Array {
  //Convert from parameters
  let countries = arg0_countries
  let out_height = arg2_height
  let out_width = arg1_width

  //Declare local instance variables
  let canvas = document.createElement('canvas')
  let ctx: CanvasRenderingContext2D | null

  //Function body
  canvas.width = out_width
  canvas.height = out_height
  ctx = canvas.getContext('2d')
  if (!ctx)
    return new Uint8Array(out_width*out_height*4).fill(255)

  ctx.clearRect(0, 0, out_width, out_height)
  ctx.beginPath()
  for (let i = 0; i < countries.length; i++) {
    let geometry = countries[i]?.geometry
    if (!geometry)
      continue
    let polygons: number[][][][] =
      geometry.type === 'Polygon'
        ? [geometry.coordinates as number[][][]]
        : geometry.type === 'MultiPolygon'
          ? (geometry.coordinates as number[][][][])
          : []
    for (let x = 0; x < polygons.length; x++) {
      let poly = polygons[x]
      for (let y = 0; y < poly.length; y++) {
        let ring = poly[y]
        for (let z = 0; z < ring.length; z++) {
          let [lng, lat] = ring[z]
          let px = ((lng + 180)/360)*out_width
          let py = ((90 - lat)/180)*out_height
          if (z === 0)
            ctx.moveTo(px, py)
          else
            ctx.lineTo(px, py)
        }
        ctx.closePath()
      }
    }
  }
  ctx.fillStyle = '#ffffff'
  ctx.fill('evenodd')

  let img = ctx.getImageData(0, 0, out_width, out_height)
  canvas.width = 0
  canvas.height = 0

  //Return statement
  return new Uint8Array(img.data.buffer)
}


/**
 * Returns a cached 256-entry RGBA8 lookup table for a continuous D3 colour palette.
 *
 * @param {ColorPalette} arg0_palette
 * @param {boolean} arg1_invert
 *
 * @returns {Uint8Array}
 */
export function getCachedPaletteRgbaLut (arg0_palette: ColorPalette, arg1_invert: boolean): Uint8Array {
  //Convert from parameters
  let invert = arg1_invert
  let palette = arg0_palette

  //Declare local instance variables
  let key = `${palette}:${invert ? 1 : 0}`
  let cached = cached_palette_rgba_luts.get(key)

  //Guard clauses
  if (cached)
    return cached

  //Function body
  let rgb = getPaletteLUT(palette, invert)
  let rgba = new Uint8Array(256*4)
  for (let i = 0; i < 256; i++) {
    rgba[i*4 + 0] = rgb[i*3 + 0]
    rgba[i*4 + 1] = rgb[i*3 + 1]
    rgba[i*4 + 2] = rgb[i*3 + 2]
    rgba[i*4 + 3] = 255
  }
  cached_palette_rgba_luts.set(key, rgba)

  //Return statement
  return rgba
}


/**
 * Returns cached WGS84 cell areas (km²) as Float32Array for Land Surface tri-phase coastal blending.
 *
 * @param {number} arg0_width
 * @param {number} arg1_height
 *
 * @returns {Float32Array}
 */
export function getCachedRowAreaF32 (arg0_width: number, arg1_height: number): Float32Array {
  //Convert from parameters
  let h = arg1_height
  let w = arg0_width

  //Declare local instance variables
  let key = `${w}x${h}`
  let cached = cached_row_area_f32.get(key)

  //Guard clauses
  if (cached)
    return cached

  //Function body
  let area64 = computeWgs84RowAreaKm2(w, h)
  let area32 = new Float32Array(h)
  for (let y = 0; y < h; y++)
    area32[y] = area64[y]
  cached_row_area_f32.set(key, area32)

  //Return statement
  return area32
}


/**
 * Allocates or retrieves a persistent double-buffered pair of WebGL2 textures for a given slot, dimension, and format.
 *
 * @param {any} arg0_device
 * @param {number} arg1_width
 * @param {number} arg2_height
 * @param {'r32float' | 'r8unorm'} arg3_format
 * @param {string} [arg4_slot_id='default']
 *
 * @returns {DoubleBufferedTexturePair | null}
 */
export function getOrCreateDoubleBufferPair (
  arg0_device: any,
  arg1_width: number,
  arg2_height: number,
  arg3_format: GpuRasterTextureFormat,
  arg4_slot_id?: string
): DoubleBufferedTexturePair | null {
  //Convert from parameters
  let device = arg0_device
  let format = arg3_format
  let height = arg2_height
  let slot_id = (arg4_slot_id && arg4_slot_id.length > 0) ? arg4_slot_id : 'default'
  let width = arg1_width

  //Guard clauses
  if (!device || width <= 0 || height <= 0)
    return null

  //Declare local instance variables
  let key = `${slot_id}:${format}:${width}x${height}`
  let existing = double_buffer_pairs.get(key)

  if (existing) {
    //Touch key for LRU ordering so active stacked slots are never evicted first
    double_buffer_pairs.delete(key)
    double_buffer_pairs.set(key, existing)
    return existing
  }

  //Function body
  //Allow up to 8 double-buffered slots (~4 simultaneous rasters) before evicting the least-recently-used non-displayed pair
  if (double_buffer_pairs.size >= 8) {
    let evict_key: string | undefined
    let displayed_values = new Set<any>(active_displayed_by_slot.values())
    for (let k of double_buffer_pairs.keys()) {
      let cand = double_buffer_pairs.get(k)!
      if (!displayed_values.has(cand.a) && !displayed_values.has(cand.b)) {
        evict_key = k
        break
      }
    }
    if (evict_key === undefined)
      evict_key = double_buffer_pairs.keys().next().value
    if (evict_key !== undefined) {
      let old_pair = double_buffer_pairs.get(evict_key)!
      double_buffer_pairs.delete(evict_key)
      active_displayed_by_slot.forEach((arg0_tex, arg1_sid) => {
        if (arg0_tex === old_pair.a || arg0_tex === old_pair.b)
          active_displayed_by_slot.delete(arg1_sid)
      })
      if (old_pair.a)
        texture_upload_tokens.delete(old_pair.a)
      if (old_pair.b)
        texture_upload_tokens.delete(old_pair.b)
      old_pair.a?.destroy?.()
      old_pair.b?.destroy?.()
    }
  }

  let sampler = {
    addressModeU: 'clamp-to-edge',
    addressModeV: 'clamp-to-edge',
    magFilter: 'nearest',
    minFilter: 'nearest',
  }

  let tex_a = device.createTexture({
    dimension: '2d',
    format,
    height,
    mipLevels: 1,
    sampler,
    usage: TEXTURE_USAGE_SAMPLE_COPY_DST,
    width,
  })
  let tex_b = device.createTexture({
    dimension: '2d',
    format,
    height,
    mipLevels: 1,
    sampler,
    usage: TEXTURE_USAGE_SAMPLE_COPY_DST,
    width,
  })

  let pair: DoubleBufferedTexturePair = {
    a: tex_a,
    b: tex_b,
    format,
    height,
    width,
  }
  double_buffer_pairs.set(key, pair)

  //Return statement
  return pair
}


/**
 * Verifies that a pre-uploaded WebGL2 streaming texture is still alive on the active device
 * and holds the exact raster for the given upload token.
 *
 * @param {any} arg0_texture
 * @param {number | undefined} arg1_token
 *
 * @returns {boolean}
 */
export function isGpuStreamingTargetValid (arg0_texture: any, arg1_token: number | undefined): boolean {
  //Convert from parameters
  let texture = arg0_texture
  let token = arg1_token

  //Guard clauses
  if (!texture || !token)
    return false
  if (!isGpuTextureAlive(texture, active_gpu_device))
    return false

  //Return statement
  return texture_upload_tokens.get(texture) === token
}


/**
 * Returns whether a luma.gl WebGL2 Texture object is still alive, undestroyed, and belongs to the expected device.
 *
 * @param {any} arg0_texture
 * @param {any} [arg1_device]
 *
 * @returns {boolean}
 */
export function isGpuTextureAlive (arg0_texture: any, arg1_device?: any): boolean {
  //Convert from parameters
  let device = arg1_device
  let texture = arg0_texture

  //Guard clauses
  if (!texture || texture.destroyed || !texture.handle)
    return false
  if (device && texture.device && texture.device !== device)
    return false

  //Return statement
  return true
}


/**
 * Marks a texture as the currently displayed front buffer for its raster slot so subsequent streams write to the back slot.
 *
 * @param {any} arg0_texture
 * @param {string} [arg1_slot_id='default']
 *
 * @returns {void}
 */
export function markGpuTextureDisplayed (arg0_texture: any, arg1_slot_id?: string): void {
  //Convert from parameters
  let slot_id = (arg1_slot_id && arg1_slot_id.length > 0) ? arg1_slot_id : 'default'
  let texture = arg0_texture

  //Function body
  if (texture)
    active_displayed_by_slot.set(slot_id, texture)
  else
    active_displayed_by_slot.delete(slot_id)
}


/**
 * Releases double-buffered textures allocated specifically for a disabled raster slot.
 *
 * @param {string} arg0_slot_id
 *
 * @returns {void}
 */
export function releaseGpuStreamingSlot (arg0_slot_id: string): void {
  //Convert from parameters
  let slot_id = arg0_slot_id

  //Guard clauses
  if (!slot_id || slot_id === 'default')
    return

  //Function body
  let prefix = `${slot_id}:`
  active_displayed_by_slot.delete(slot_id)
  for (let k of Array.from(double_buffer_pairs.keys())) {
    if (k.startsWith(prefix)) {
      let pair = double_buffer_pairs.get(k)!
      double_buffer_pairs.delete(k)
      if (pair.a)
        texture_upload_tokens.delete(pair.a)
      if (pair.b)
        texture_upload_tokens.delete(pair.b)
      pair.a?.destroy?.()
      pair.b?.destroy?.()
    }
  }
}


/**
 * Registers an active Deck.gl WebGL2 device and layer owner for direct worker-to-GPU stripe streaming uploads.
 * Reference-counting owners prevents projection switches (where the new layer initialises before the previous
 * layer finalises on the same device) from destroying shared double-buffered textures in use.
 *
 * @param {any} arg0_device
 * @param {object} [arg1_owner]
 *
 * @returns {void}
 */
export function registerGpuRasterDevice (arg0_device: any, arg1_owner?: object): void {
  //Convert from parameters
  let device = arg0_device
  let owner = arg1_owner

  //Guard clauses
  if (!device)
    return

  //Function body
  if (active_gpu_device && active_gpu_device !== device) {
    active_device_owners.clear()
    active_gpu_device_anon_refs = 0
    unregisterGpuRasterDevice(active_gpu_device)
  }
  active_gpu_device = device
  if (owner)
    active_device_owners.add(owner)
  else
    active_gpu_device_anon_refs++
}


/**
 * Releases double-buffered streaming textures only once the last owning layer on the WebGL2 device is finalised.
 *
 * @param {any} arg0_device
 * @param {object} [arg1_owner]
 *
 * @returns {void}
 */
export function unregisterGpuRasterDevice (arg0_device: any, arg1_owner?: object): void {
  //Convert from parameters
  let device = arg0_device
  let owner = arg1_owner

  //Guard clauses
  if (!device || active_gpu_device !== device)
    return

  //Function body
  if (owner)
    active_device_owners.delete(owner)
  else
    active_gpu_device_anon_refs = Math.max(0, active_gpu_device_anon_refs - 1)

  if (active_device_owners.size > 0 || active_gpu_device_anon_refs > 0)
    return

  double_buffer_pairs.forEach((arg0_pair) => {
    if (arg0_pair.a)
      texture_upload_tokens.delete(arg0_pair.a)
    if (arg0_pair.b)
      texture_upload_tokens.delete(arg0_pair.b)
    arg0_pair.a?.destroy?.()
    arg0_pair.b?.destroy?.()
  })
  double_buffer_pairs.clear()
  active_displayed_by_slot.clear()
  active_gpu_device = null
}


/**
 * Uploads a single decoded horizontal raster stripe directly to the back-buffer WebGL2 texture via texSubImage2D,
 * restoring prior WebGL binding and pixel-unpack alignment state cleanly.
 *
 * @param {GpuStreamingUploadTarget} arg0_target
 * @param {number} arg1_y0
 * @param {number} arg2_rows
 * @param {Float32Array | Uint8Array} arg3_stripe_data
 *
 * @returns {void}
 */
export function uploadGpuStripe (
  arg0_target: GpuStreamingUploadTarget,
  arg1_y0: number,
  arg2_rows: number,
  arg3_stripe_data: Float32Array | Uint8Array
): void {
  //Convert from parameters
  let rows = arg2_rows
  let stripe_data = arg3_stripe_data
  let target = arg0_target
  let y0 = arg1_y0

  //Guard clauses
  if (!target || !target.gl || !target.texture || !target.texture.handle)
    return

  //Declare local instance variables
  let gl = target.gl

  //Function body
  //Avoid synchronous gl.getParameter(TEXTURE_BINDING_2D) GPU-process IPC stalls;
  //luma.gl always rebinds its sampler texture units explicitly before every model.draw()
  gl.activeTexture(gl.TEXTURE0)
  gl.bindTexture(gl.TEXTURE_2D, target.texture.handle)
  if (target.format === 'rg8unorm') {
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 2)
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      y0,
      target.width,
      rows,
      gl.RG,
      gl.UNSIGNED_BYTE,
      stripe_data as Uint8Array
    )
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)
  } else if (target.is_u8) {
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      y0,
      target.width,
      rows,
      gl.RED,
      gl.UNSIGNED_BYTE,
      stripe_data as Uint8Array
    )
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)
  } else {
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      y0,
      target.width,
      rows,
      gl.RED,
      gl.FLOAT,
      stripe_data as Float32Array
    )
  }
  gl.bindTexture(gl.TEXTURE_2D, null)
}
