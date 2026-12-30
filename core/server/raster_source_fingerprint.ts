/**
 * Fast stat-gated SHA-1 content fingerprinting and sidecar manifest helpers for raster caches.
 *
 * Distinguishes genuine upstream GeoPNG/GeoJSON byte modifications from timestamp-only touches,
 * git checkouts, or no-op re-exports so background pack compilers never thrash on identical bytes.
 *
 * @module core/server/raster_source_fingerprint
 */

import crypto from 'crypto'
import fs from 'fs'
import path from 'path'

export interface RasterFileFingerprint {
  mtime_ms: number
  sha1?: string
  size: number
}

export interface DvtpSidecarManifest {
  frame_count: number
  layer_id: string
  max_source_mtime_ms: number
  pack_mtime_ms: number
  pack_size: number
  sources: Record<string, RasterFileFingerprint>
  version: number
}

export interface GenuineFileChangeResult {
  changed: boolean
  missing: boolean
  mtime_advanced: boolean
  mtime_ms: number
  sha1?: string
  size: number
  touched_only: boolean
}

let MTIME_EPSILON_MS = 1.0


/**
 * Computes a streaming SHA-1 hex digest for a file asynchronously without blocking the event loop.
 *
 * @param {string} arg0_file_path
 *
 * @returns {Promise<string | null>}
 */
export function computeFileSha1Async (arg0_file_path: string): Promise<string | null> {
  //Convert from parameters
  let file_path = arg0_file_path

  //Guard clauses
  if (!file_path)
    return Promise.resolve(null)

  //Return statement
  return new Promise<string | null>((arg0_resolve) => {
    let hash = crypto.createHash('sha1')
    let stream = fs.createReadStream(file_path, { highWaterMark: 262144 })
    stream.on('data', (arg0_chunk) => hash.update(arg0_chunk))
    stream.once('error', () => arg0_resolve(null))
    stream.once('end', () => arg0_resolve(hash.digest('hex')))
  })
}


/**
 * Computes a SHA-1 hex digest for a file synchronously.
 *
 * @param {string} arg0_file_path
 *
 * @returns {string | null}
 */
export function computeFileSha1Sync (arg0_file_path: string): string | null {
  //Convert from parameters
  let file_path = arg0_file_path

  //Guard clauses
  if (!file_path)
    return null

  //Function body
  try {
    let buf = fs.readFileSync(file_path)
    return crypto.createHash('sha1').update(buf).digest('hex')
  } catch {
    return null
  }
}


/**
 * Resolves the sidecar fingerprint manifest path paired with a `.dvtp` pack archive.
 *
 * @param {string} arg0_pack_path
 *
 * @returns {string}
 */
export function getTimelapseManifestPath (arg0_pack_path: string): string {
  //Convert from parameters
  let pack_path = arg0_pack_path

  //Return statement
  return `${pack_path}.manifest.json`
}


/**
 * Loads a `.dvtp.manifest.json` sidecar fingerprint file if present and structurally valid.
 *
 * @param {string} arg0_pack_path
 *
 * @returns {DvtpSidecarManifest | null}
 */
export function loadTimelapseSidecarManifest (arg0_pack_path: string): DvtpSidecarManifest | null {
  //Convert from parameters
  let manifest_path = getTimelapseManifestPath(arg0_pack_path)

  //Guard clauses
  if (!fs.existsSync(manifest_path))
    return null

  //Function body
  try {
    let parsed = JSON.parse(fs.readFileSync(manifest_path, 'utf8')) as DvtpSidecarManifest
    if (
      !parsed ||
      parsed.version !== 1 ||
      typeof parsed.layer_id !== 'string' ||
      typeof parsed.sources !== 'object' ||
      parsed.sources === null
    ) {
      return null
    }
    return parsed
  } catch {
    return null
  }
}


/**
 * Atomically writes a `.dvtp.manifest.json` sidecar fingerprint file next to its `.dvtp` pack.
 *
 * @param {string} arg0_pack_path
 * @param {DvtpSidecarManifest} arg1_manifest
 *
 * @returns {void}
 */
export function saveTimelapseSidecarManifest (
  arg0_pack_path: string,
  arg1_manifest: DvtpSidecarManifest
): void {
  //Convert from parameters
  let manifest = arg1_manifest
  let manifest_path = getTimelapseManifestPath(arg0_pack_path)

  //Declare local instance variables
  let dir = path.dirname(manifest_path)
  let tmp_path = `${manifest_path}.${process.pid}.tmp`

  //Function body
  try {
    if (!fs.existsSync(dir))
      fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(tmp_path, `${JSON.stringify(manifest)}\n`, 'utf8')
    try {
      fs.renameSync(tmp_path, manifest_path)
    } catch {
      fs.writeFileSync(manifest_path, `${JSON.stringify(manifest)}\n`, 'utf8')
      try {
        fs.unlinkSync(tmp_path)
      } catch {}
    }
  } catch {}
}


/**
 * Verifies asynchronously whether a source file has undergone a genuine byte-level change
 * compared to its recorded `{ mtime_ms, size, sha1 }` fingerprint.
 *
 * @param {string} arg0_file_path
 * @param {RasterFileFingerprint} arg1_recorded
 *
 * @returns {Promise<GenuineFileChangeResult>}
 */
export async function verifyGenuineFileChangeAsync (
  arg0_file_path: string,
  arg1_recorded: RasterFileFingerprint
): Promise<GenuineFileChangeResult> {
  //Convert from parameters
  let file_path = arg0_file_path
  let recorded = arg1_recorded

  //Function body
  let st: fs.Stats
  try {
    st = await fs.promises.stat(file_path)
  } catch {
    return {
      changed: true,
      missing: true,
      mtime_advanced: false,
      mtime_ms: 0,
      size: 0,
      touched_only: false,
    }
  }

  let mtime_advanced = st.mtimeMs > recorded.mtime_ms + MTIME_EPSILON_MS
  let size_changed = recorded.size > 0 && st.size !== recorded.size

  if (!mtime_advanced && !size_changed) {
    return {
      changed: false,
      missing: false,
      mtime_advanced: false,
      mtime_ms: st.mtimeMs,
      sha1: recorded.sha1,
      size: st.size,
      touched_only: false,
    }
  }

  if (size_changed) {
    return {
      changed: true,
      missing: false,
      mtime_advanced,
      mtime_ms: st.mtimeMs,
      size: st.size,
      touched_only: false,
    }
  }

  if (recorded.sha1) {
    let cur_sha1 = await computeFileSha1Async(file_path)
    if (cur_sha1 && cur_sha1 === recorded.sha1) {
      return {
        changed: false,
        missing: false,
        mtime_advanced: true,
        mtime_ms: st.mtimeMs,
        sha1: cur_sha1,
        size: st.size,
        touched_only: true,
      }
    }
    return {
      changed: true,
      missing: false,
      mtime_advanced: true,
      mtime_ms: st.mtimeMs,
      sha1: cur_sha1 || undefined,
      size: st.size,
      touched_only: false,
    }
  }

  //No prior SHA-1 recorded (legacy entry): advancing mtime counts as changed until recompiled with fingerprint
  return {
    changed: true,
    missing: false,
    mtime_advanced: true,
    mtime_ms: st.mtimeMs,
    size: st.size,
    touched_only: false,
  }
}


/**
 * Verifies synchronously whether a source file has undergone a genuine byte-level change
 * compared to its recorded `{ mtime_ms, size, sha1 }` fingerprint.
 *
 * @param {string} arg0_file_path
 * @param {RasterFileFingerprint} arg1_recorded
 *
 * @returns {GenuineFileChangeResult}
 */
export function verifyGenuineFileChangeSync (
  arg0_file_path: string,
  arg1_recorded: RasterFileFingerprint
): GenuineFileChangeResult {
  //Convert from parameters
  let file_path = arg0_file_path
  let recorded = arg1_recorded

  //Function body
  let st: fs.Stats
  try {
    st = fs.statSync(file_path)
  } catch {
    return {
      changed: true,
      missing: true,
      mtime_advanced: false,
      mtime_ms: 0,
      size: 0,
      touched_only: false,
    }
  }

  let mtime_advanced = st.mtimeMs > recorded.mtime_ms + MTIME_EPSILON_MS
  let size_changed = recorded.size > 0 && st.size !== recorded.size

  if (!mtime_advanced && !size_changed) {
    return {
      changed: false,
      missing: false,
      mtime_advanced: false,
      mtime_ms: st.mtimeMs,
      sha1: recorded.sha1,
      size: st.size,
      touched_only: false,
    }
  }

  if (size_changed) {
    return {
      changed: true,
      missing: false,
      mtime_advanced,
      mtime_ms: st.mtimeMs,
      size: st.size,
      touched_only: false,
    }
  }

  if (recorded.sha1) {
    let cur_sha1 = computeFileSha1Sync(file_path)
    if (cur_sha1 && cur_sha1 === recorded.sha1) {
      return {
        changed: false,
        missing: false,
        mtime_advanced: true,
        mtime_ms: st.mtimeMs,
        sha1: cur_sha1,
        size: st.size,
        touched_only: true,
      }
    }
    return {
      changed: true,
      missing: false,
      mtime_advanced: true,
      mtime_ms: st.mtimeMs,
      sha1: cur_sha1 || undefined,
      size: st.size,
      touched_only: false,
    }
  }

  return {
    changed: true,
    missing: false,
    mtime_advanced: true,
    mtime_ms: st.mtimeMs,
    size: st.size,
    touched_only: false,
  }
}
