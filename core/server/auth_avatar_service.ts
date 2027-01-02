/**
 * Self-hosted profile picture (avatar) binary validator, automatic server-side
 * downscaler (`<= 512x512`, `<= 512 kB`), and local disk store under
 * `<store_dir>/avatars/`.
 *
 * Validates genuine magic bytes for PNG, JPEG, and WebP (blocking SVG/HTML/script
 * payloads), parses pixel dimensions directly from binary headers, and falls back
 * to `ffmpeg-static` to resize oversized images automatically if an API caller
 * bypasses client-side canvas downscaling.
 *
 * @module core/server/auth_avatar_service
 */

import { execFile } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import ffmpeg_static from 'ffmpeg-static'
import type { ServerAuthConfig } from './auth_config_loader.ts'
import { generateRandomToken } from './auth_crypto.ts'

export type SupportedAvatarFormat = 'jpg' | 'png' | 'webp'

export interface AvatarImageMetadata {
  content_type: 'image/jpeg' | 'image/png' | 'image/webp'
  ext: SupportedAvatarFormat
  height: number
  width: number
}

export interface SaveAvatarResult {
  avatar_url?: string
  bytes?: number
  code?: string
  error?: string
  height?: number
  ok: boolean
  resized?: boolean
  status?: number
  width?: number
}

export let AVATAR_PUBLIC_PREFIX = '/api/auth/avatar/'

let FFMPEG_RESIZE_TIMEOUT_MS = 10000
let MAX_REASONABLE_INPUT_DIM = 16384
let SAFE_AVATAR_FILENAME_RE = /^[A-Za-z0-9_-]{8,96}\.(jpg|png|webp)$/


/**
 * Deletes a previously stored local avatar file when a user replaces/removes their
 * avatar or when their account is deleted. Ignores external OAuth avatar URLs.
 *
 * @param {string} arg0_root_dir
 * @param {ServerAuthConfig} arg1_cfg
 * @param {string | null | undefined} arg2_avatar_url
 *
 * @returns {void}
 */
export function deleteLocalAvatarFile (
  arg0_root_dir: string,
  arg1_cfg: ServerAuthConfig,
  arg2_avatar_url: string | null | undefined
): void {
  //Convert from parameters
  let avatar_url = String(arg2_avatar_url || '').trim()
  let cfg = arg1_cfg
  let root_dir = arg0_root_dir

  //Guard clauses
  if (!avatar_url.startsWith(AVATAR_PUBLIC_PREFIX))
    return
  let filename = avatar_url.slice(AVATAR_PUBLIC_PREFIX.length)
  if (!SAFE_AVATAR_FILENAME_RE.test(filename))
    return

  //Function body
  let file_path = path.join(getAvatarsDirectory(root_dir, cfg), filename)
  try {
    if (fs.existsSync(file_path))
      fs.unlinkSync(file_path)
  } catch (arg0_err) {
    console.error('[AuthAvatar] Failed deleting old avatar file:', arg0_err)
  }
}


/**
 * Returns the absolute directory where user avatar files are stored.
 *
 * @param {string} arg0_root_dir
 * @param {ServerAuthConfig} arg1_cfg
 *
 * @returns {string}
 */
export function getAvatarsDirectory (arg0_root_dir: string, arg1_cfg: ServerAuthConfig): string {
  //Convert from parameters
  let cfg = arg1_cfg
  let root_dir = path.resolve(arg0_root_dir)

  //Return statement
  return path.join(path.resolve(root_dir, cfg.store_dir), 'avatars')
}


/**
 * Inspects binary magic headers and extracts exact pixel dimensions for PNG, JPEG,
 * and WebP images. Returns `null` for unsupported, malformed, or non-image buffers.
 *
 * @param {Buffer} arg0_buf
 *
 * @returns {AvatarImageMetadata | null}
 */
export function inspectAvatarImageBuffer (arg0_buf: Buffer): AvatarImageMetadata | null {
  //Convert from parameters
  let buf = arg0_buf

  //Guard clauses
  if (!Buffer.isBuffer(buf) || buf.length < 24)
    return null

  //Function body
  //1. PNG signature + IHDR chunk
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4E &&
    buf[3] === 0x47 &&
    buf[4] === 0x0D &&
    buf[5] === 0x0A &&
    buf[6] === 0x1A &&
    buf[7] === 0x0A &&
    buf.toString('ascii', 12, 16) === 'IHDR'
  ) {
    let width = buf.readUInt32BE(16)
    let height = buf.readUInt32BE(20)
    if (width > 0 && height > 0 && width <= MAX_REASONABLE_INPUT_DIM && height <= MAX_REASONABLE_INPUT_DIM) {
      return {
        content_type: 'image/png',
        ext: 'png',
        height: height,
        width: width,
      }
    }
    return null
  }

  //2. WebP (RIFF....WEBP with VP8X, VP8 , or VP8L chunk)
  if (
    buf.length >= 30 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    let chunk = buf.toString('ascii', 12, 16)
    let width = 0
    let height = 0

    if (chunk === 'VP8X' && buf.length >= 30) {
      width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16))
      height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16))
    } else if (chunk === 'VP8 ' && buf.length >= 30) {
      if (buf[23] === 0x9D && buf[24] === 0x01 && buf[25] === 0x2A) {
        width = buf.readUInt16LE(26) & 0x3FFF
        height = buf.readUInt16LE(28) & 0x3FFF
      }
    } else if (chunk === 'VP8L' && buf.length >= 25) {
      if (buf[20] === 0x2F) {
        let bits = buf.readUInt32LE(21)
        width = (bits & 0x3FFF) + 1
        height = ((bits >> 14) & 0x3FFF) + 1
      }
    }

    if (width > 0 && height > 0 && width <= MAX_REASONABLE_INPUT_DIM && height <= MAX_REASONABLE_INPUT_DIM) {
      return {
        content_type: 'image/webp',
        ext: 'webp',
        height: height,
        width: width,
      }
    }
    return null
  }

  //3. JPEG SOI (FF D8) + SOF marker scan
  if (buf[0] === 0xFF && buf[1] === 0xD8) {
    let offset = 2
    for (; offset + 4 < buf.length;) {
      if (buf[offset] !== 0xFF)
        break
      for (; offset < buf.length && buf[offset] === 0xFF;)
        offset++
      if (offset >= buf.length)
        break

      let marker = buf[offset]
      offset++

      //EOI or SOS terminates header scan
      if (marker === 0xD9 || marker === 0xDA)
        break
      //Standalone markers without length field
      if (marker === 0x01 || (marker >= 0xD0 && marker <= 0xD8))
        continue
      if (offset + 2 > buf.length)
        break

      let seg_len = buf.readUInt16BE(offset)
      if (seg_len < 2 || offset + seg_len > buf.length)
        break

      let is_sof = (
        (marker >= 0xC0 && marker <= 0xC3) ||
        (marker >= 0xC5 && marker <= 0xC7) ||
        (marker >= 0xC9 && marker <= 0xCB) ||
        (marker >= 0xCD && marker <= 0xCF)
      )
      if (is_sof && seg_len >= 7) {
        let height = buf.readUInt16BE(offset + 3)
        let width = buf.readUInt16BE(offset + 5)
        if (width > 0 && height > 0 && width <= MAX_REASONABLE_INPUT_DIM && height <= MAX_REASONABLE_INPUT_DIM) {
          return {
            content_type: 'image/jpeg',
            ext: 'jpg',
            height: height,
            width: width,
          }
        }
        return null
      }

      offset += seg_len
    }
  }

  //Return statement
  return null
}


/**
 * Resolves a requested avatar filename strictly inside `<store_dir>/avatars/` and
 * returns its disk path and MIME type, or `null` if invalid/missing.
 *
 * @param {string} arg0_root_dir
 * @param {ServerAuthConfig} arg1_cfg
 * @param {string} arg2_filename
 *
 * @returns {{ content_type: string; file_path: string } | null}
 */
export function resolveAvatarDiskFile (
  arg0_root_dir: string,
  arg1_cfg: ServerAuthConfig,
  arg2_filename: string
): { content_type: string; file_path: string } | null {
  //Convert from parameters
  let cfg = arg1_cfg
  let filename = String(arg2_filename || '').trim()
  let root_dir = arg0_root_dir

  //Guard clauses
  if (!SAFE_AVATAR_FILENAME_RE.test(filename))
    return null

  //Declare local instance variables
  let file_path = path.join(getAvatarsDirectory(root_dir, cfg), filename)
  if (!fs.existsSync(file_path))
    return null

  let content_type = 'image/png'
  if (filename.endsWith('.jpg'))
    content_type = 'image/jpeg'
  else if (filename.endsWith('.webp'))
    content_type = 'image/webp'

  //Return statement
  return {
    content_type: content_type,
    file_path: file_path,
  }
}


/**
 * Runs `ffmpeg-static` in a bounded subprocess to downscale an oversized avatar image
 * (`width > max_dim || height > max_dim`) while preserving aspect ratio.
 *
 * @param {Buffer} arg0_buf
 * @param {SupportedAvatarFormat} arg1_input_ext
 * @param {number} arg2_max_dim
 * @param {number} arg3_max_bytes
 *
 * @returns {Promise<{ buf: Buffer; meta: AvatarImageMetadata } | null>}
 */
async function resizeAvatarWithFfmpegAsync (
  arg0_buf: Buffer,
  arg1_input_ext: SupportedAvatarFormat,
  arg2_max_dim: number,
  arg3_max_bytes: number
): Promise<{ buf: Buffer; meta: AvatarImageMetadata } | null> {
  //Convert from parameters
  let input_buf = arg0_buf
  let input_ext = arg1_input_ext
  let max_bytes = arg3_max_bytes
  let max_dim = arg2_max_dim

  //Declare local instance variables
  let ffmpeg_bin = typeof ffmpeg_static === 'string' ? ffmpeg_static : ''
  if (!ffmpeg_bin || !fs.existsSync(ffmpeg_bin))
    return null

  let tmp_dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dataview-avatar-resize-'))
  let in_path = path.join(tmp_dir, `in.${input_ext}`)

  let runFfmpeg = (arg0_args: string[]): Promise<boolean> => {
    return new Promise((arg0_resolve) => {
      execFile(ffmpeg_bin, arg0_args, { timeout: FFMPEG_RESIZE_TIMEOUT_MS }, (arg0_err) => {
        arg0_resolve(!arg0_err)
      })
    })
  }

  //Function body
  try {
    fs.writeFileSync(in_path, input_buf)
    let vf_expr = `scale='min(${max_dim},iw)':'min(${max_dim},ih)':force_original_aspect_ratio=decrease`

    //Try native format first, then fallback to WebP and JPEG if output exceeds max_bytes
    let candidates: Array<{ args: string[]; out_name: string }> = [
      {
        args: ['-y', '-loglevel', 'error', '-i', in_path, '-vf', vf_expr, '-frames:v', '1', path.join(tmp_dir, `out.${input_ext}`)],
        out_name: `out.${input_ext}`,
      },
      {
        args: ['-y', '-loglevel', 'error', '-i', in_path, '-vf', vf_expr, '-frames:v', '1', '-quality', '82', path.join(tmp_dir, 'out.webp')],
        out_name: 'out.webp',
      },
      {
        args: ['-y', '-loglevel', 'error', '-i', in_path, '-vf', vf_expr, '-frames:v', '1', '-q:v', '5', path.join(tmp_dir, 'out.jpg')],
        out_name: 'out.jpg',
      },
    ]

    for (let i = 0; i < candidates.length; i++) {
      let ok = await runFfmpeg(candidates[i].args)
      if (!ok)
        continue
      let out_path = path.join(tmp_dir, candidates[i].out_name)
      if (!fs.existsSync(out_path))
        continue
      let out_buf = fs.readFileSync(out_path)
      if (out_buf.length === 0 || out_buf.length > max_bytes)
        continue
      let out_meta = inspectAvatarImageBuffer(out_buf)
      if (out_meta && out_meta.width <= max_dim && out_meta.height <= max_dim)
        return { buf: out_buf, meta: out_meta }
    }
  } catch (arg0_err) {
    console.error('[AuthAvatar] Server-side resize failed:', arg0_err)
  } finally {
    try {
      fs.rmSync(tmp_dir, { force: true, recursive: true })
    } catch {}
  }

  //Return statement
  return null
}


/**
 * Validates, auto-resizes (if exceeding `cfg.avatar_max_dimension`), and persists a
 * user's uploaded profile picture under `<store_dir>/avatars/`, cleaning up any prior
 * local avatar file.
 *
 * @param {string} arg0_root_dir
 * @param {ServerAuthConfig} arg1_cfg
 * @param {string} arg2_user_id
 * @param {Buffer} arg3_raw_buf
 * @param {string | null} [arg4_old_avatar_url]
 *
 * @returns {Promise<SaveAvatarResult>}
 */
export async function saveUserAvatarAsync (
  arg0_root_dir: string,
  arg1_cfg: ServerAuthConfig,
  arg2_user_id: string,
  arg3_raw_buf: Buffer,
  arg4_old_avatar_url?: string | null
): Promise<SaveAvatarResult> {
  //Convert from parameters
  let cfg = arg1_cfg
  let old_avatar_url = arg4_old_avatar_url || null
  let raw_buf = arg3_raw_buf
  let root_dir = arg0_root_dir
  let user_id = arg2_user_id

  //Guard clauses
  if (!Buffer.isBuffer(raw_buf) || raw_buf.length === 0) {
    return {
      code: 'INVALID_AVATAR_IMAGE',
      error: 'Please select a valid PNG, JPEG, or WebP image.',
      ok: false,
      status: 400,
    }
  }
  if (raw_buf.length > cfg.avatar_max_bytes) {
    let max_kb = Math.round(cfg.avatar_max_bytes/1024)
    return {
      code: 'AVATAR_TOO_LARGE',
      error: `Profile picture must be at most ${max_kb} kB.`,
      ok: false,
      status: 413,
    }
  }

  //Declare local instance variables
  let meta = inspectAvatarImageBuffer(raw_buf)
  if (!meta) {
    return {
      code: 'INVALID_AVATAR_IMAGE',
      error: 'Unsupported image format. Please upload a PNG, JPEG, or WebP image.',
      ok: false,
      status: 400,
    }
  }

  let final_buf = raw_buf
  let final_meta = meta
  let resized = false

  //Function body
  if (meta.width > cfg.avatar_max_dimension || meta.height > cfg.avatar_max_dimension) {
    let converted = await resizeAvatarWithFfmpegAsync(
      raw_buf,
      meta.ext,
      cfg.avatar_max_dimension,
      cfg.avatar_max_bytes
    )
    if (!converted) {
      return {
        code: 'INVALID_AVATAR_IMAGE',
        error: `Could not resize image to ${cfg.avatar_max_dimension}x${cfg.avatar_max_dimension} px within ${Math.round(cfg.avatar_max_bytes/1024)} kB.`,
        ok: false,
        status: 400,
      }
    }
    final_buf = converted.buf
    final_meta = converted.meta
    resized = true
  }

  let avatars_dir = getAvatarsDirectory(root_dir, cfg)
  let safe_uid = user_id.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) || 'user'
  let cache_token = generateRandomToken(6).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 10)
  let filename = `${safe_uid}_${cache_token}.${final_meta.ext}`
  let out_path = path.join(avatars_dir, filename)

  try {
    fs.mkdirSync(avatars_dir, { recursive: true })
    fs.writeFileSync(out_path, final_buf)
  } catch (arg0_err) {
    console.error('[AuthAvatar] Failed writing avatar file:', arg0_err)
    return {
      code: 'INTERNAL_ERROR',
      error: 'Failed to save profile picture.',
      ok: false,
      status: 500,
    }
  }

  deleteLocalAvatarFile(root_dir, cfg, old_avatar_url)

  //Return statement
  return {
    avatar_url: `${AVATAR_PUBLIC_PREFIX}${filename}`,
    bytes: final_buf.length,
    height: final_meta.height,
    ok: true,
    resized: resized,
    width: final_meta.width,
  }
}
