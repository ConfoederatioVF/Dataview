/**
 * Client-side profile picture (avatar) validator and automatic canvas resizer.
 *
 * Enforces the configured maximum pixel resolution (`512x512`) and file size
 * (`512 kB`). Images already within both limits in PNG/JPEG/WebP format pass through
 * losslessly; larger images are downscaled proportionally with high-quality smoothing
 * and encoded to WebP/JPEG until fitting within the byte budget.
 *
 * @module core/framework/auth/avatar_upload_utils
 */

export interface PrepareAvatarOptions {
  max_bytes: number
  max_dimension: number
}

export interface PrepareAvatarResult {
  blob?: Blob
  code?: 'AVATAR_TOO_LARGE' | 'INVALID_AVATAR_IMAGE'
  content_type?: 'image/jpeg' | 'image/png' | 'image/webp'
  height?: number
  ok: boolean
  resized?: boolean
  width?: number
}

let PASSTHROUGH_MIME_TYPES = new Set<string>(['image/jpeg', 'image/png', 'image/webp'])


/**
 * Encodes a canvas into a `Blob` at a requested MIME type and quality.
 *
 * @param {HTMLCanvasElement} arg0_canvas
 * @param {string} arg1_mime
 * @param {number} [arg2_quality]
 *
 * @returns {Promise<Blob | null>}
 */
function canvasToBlobAsync (
  arg0_canvas: HTMLCanvasElement,
  arg1_mime: string,
  arg2_quality?: number
): Promise<Blob | null> {
  //Convert from parameters
  let canvas = arg0_canvas
  let mime = arg1_mime
  let quality = arg2_quality

  //Return statement
  return new Promise((arg0_resolve) => {
    try {
      canvas.toBlob((arg0_blob) => {
        arg0_resolve(arg0_blob)
      }, mime, quality)
    } catch {
      arg0_resolve(null)
    }
  })
}


/**
 * Decodes a browser `File` into an `HTMLImageElement` fallback when `createImageBitmap`
 * is unavailable or fails on exotic metadata.
 *
 * @param {File} arg0_file
 *
 * @returns {Promise<HTMLImageElement | null>}
 */
function decodeFileViaImageElementAsync (arg0_file: File): Promise<HTMLImageElement | null> {
  //Convert from parameters
  let file = arg0_file

  //Return statement
  return new Promise((arg0_resolve) => {
    let obj_url = URL.createObjectURL(file)
    let img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(obj_url)
      arg0_resolve(img)
    }
    img.onerror = () => {
      URL.revokeObjectURL(obj_url)
      arg0_resolve(null)
    }
    img.src = obj_url
  })
}


/**
 * Validates and prepares a selected image file for upload as a Dataview profile picture,
 * automatically downscaling images above `max_dimension` (`512x512`) and compressing to
 * fit within `max_bytes` (`512 kB`).
 *
 * @param {File} arg0_file
 * @param {PrepareAvatarOptions} arg1_options
 *
 * @returns {Promise<PrepareAvatarResult>}
 */
export async function prepareAvatarUploadAsync (
  arg0_file: File,
  arg1_options: PrepareAvatarOptions
): Promise<PrepareAvatarResult> {
  //Convert from parameters
  let file = arg0_file
  let max_bytes = Math.max(32768, Math.trunc(arg1_options.max_bytes || 524288))
  let max_dim = Math.max(64, Math.trunc(arg1_options.max_dimension || 512))

  //Guard clauses
  if (!file || typeof document === 'undefined')
    return { code: 'INVALID_AVATAR_IMAGE', ok: false }

  let raw_type = String(file.type || '').toLowerCase()
  if (raw_type === 'image/svg+xml' || (raw_type && !raw_type.startsWith('image/')))
    return { code: 'INVALID_AVATAR_IMAGE', ok: false }

  //Declare local instance variables
  let bitmap: ImageBitmap | null = null
  let fallback_img: HTMLImageElement | null = null
  let src_h = 0
  let src_w = 0

  //Function body
  try {
    if (typeof createImageBitmap === 'function') {
      try {
        bitmap = await createImageBitmap(file)
        src_w = bitmap.width
        src_h = bitmap.height
      } catch {
        bitmap = null
      }
    }

    if (!bitmap) {
      fallback_img = await decodeFileViaImageElementAsync(file)
      if (!fallback_img)
        return { code: 'INVALID_AVATAR_IMAGE', ok: false }
      src_w = fallback_img.naturalWidth || fallback_img.width
      src_h = fallback_img.naturalHeight || fallback_img.height
    }

    if (src_w <= 0 || src_h <= 0)
      return { code: 'INVALID_AVATAR_IMAGE', ok: false }

    let needs_resize = src_w > max_dim || src_h > max_dim
    let scale = needs_resize ? (max_dim/Math.max(src_w, src_h)) : 1
    let dst_w = Math.max(1, Math.round(src_w*scale))
    let dst_h = Math.max(1, Math.round(src_h*scale))

    //Lossless passthrough if already within resolution, byte budget, and allowed format
    if (!needs_resize && file.size <= max_bytes && PASSTHROUGH_MIME_TYPES.has(raw_type)) {
      return {
        blob: file,
        content_type: raw_type as 'image/jpeg' | 'image/png' | 'image/webp',
        height: dst_h,
        ok: true,
        resized: false,
        width: dst_w,
      }
    }

    let canvas = document.createElement('canvas')
    canvas.width = dst_w
    canvas.height = dst_h
    let ctx = canvas.getContext('2d')
    if (!ctx)
      return { code: 'INVALID_AVATAR_IMAGE', ok: false }

    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.clearRect(0, 0, dst_w, dst_h)
    ctx.drawImage(bitmap || fallback_img!, 0, 0, dst_w, dst_h)

    //Try WebP first (supports transparency & compact size), then JPEG fallback
    let attempts: Array<{ mime: 'image/jpeg' | 'image/webp'; quality: number }> = [
      { mime: 'image/webp', quality: 0.92 },
      { mime: 'image/webp', quality: 0.84 },
      { mime: 'image/webp', quality: 0.74 },
      { mime: 'image/webp', quality: 0.62 },
      { mime: 'image/webp', quality: 0.50 },
      { mime: 'image/jpeg', quality: 0.88 },
      { mime: 'image/jpeg', quality: 0.76 },
      { mime: 'image/jpeg', quality: 0.64 },
      { mime: 'image/jpeg', quality: 0.50 },
    ]

    for (let i = 0; i < attempts.length; i++) {
      let attempt = attempts[i]
      let blob = await canvasToBlobAsync(canvas, attempt.mime, attempt.quality)
      if (!blob || blob.size === 0)
        continue
      //Ensure browser actually encoded the requested MIME (some browsers silently fallback to PNG)
      let actual_type = String(blob.type || '').toLowerCase()
      if (!PASSTHROUGH_MIME_TYPES.has(actual_type))
        continue
      if (blob.size <= max_bytes) {
        return {
          blob: blob,
          content_type: actual_type as 'image/jpeg' | 'image/png' | 'image/webp',
          height: dst_h,
          ok: true,
          resized: needs_resize,
          width: dst_w,
        }
      }
    }

    //Return statement
    return {
      code: 'AVATAR_TOO_LARGE',
      ok: false,
    }
  } finally {
    if (bitmap && typeof bitmap.close === 'function')
      bitmap.close()
  }
}
