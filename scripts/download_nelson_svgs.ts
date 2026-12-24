/**
 * Downloads all historical world map SVGs and companion gazetteer (`index.htm`) from
 * `http://www.worldhistorymaps.com/World/index.htm` into
 * `F:/Active Projects/Project 1509 - SVEA/histmap/1.data_raw/polities_Nelson/` (resolved via filepath_defines.json5).
 *
 * Resumable: skips already-downloaded non-empty SVG files unless `--force` is supplied.
 *
 * Usage:
 *   node ./scripts/download_nelson_svgs.ts
 *   node ./scripts/download_nelson_svgs.ts --concurrency 6
 *
 * @module scripts/download_nelson_svgs
 */

import fs from 'node:fs'
import path from 'node:path'
import { FilepathDefines } from '../core/server/filepath_defines.ts'

let BASE_URL = 'http://www.worldhistorymaps.com/World/'
let INDEX_URL = 'http://www.worldhistorymaps.com/World/index.htm'


/**
 * Fetches a URL as UTF-8 text with retry and exponential backoff.
 *
 * @param {string} arg0_url
 * @param {number} [arg1_retries=4]
 *
 * @returns {Promise<string>}
 */
async function fetchTextWithRetry (arg0_url: string, arg1_retries: number = 4): Promise<string> {
  //Convert from parameters
  let retries = arg1_retries
  let url = arg0_url

  //Declare local instance variables
  let last_err: unknown = null

  //Function body
  for (let i = 0; i <= retries; i++) {
    try {
      let controller = new AbortController()
      let timer = setTimeout(() => controller.abort(), 25000)
      let res = await fetch(url, {
        headers: {
          'Accept': 'text/html,image/svg+xml,application/xml;q=0.9,*/*;q=0.8',
          'User-Agent': 'Dataview-Nelson-ETL/1.0 (worldhistorymaps.com attribution archive)',
        },
        signal: controller.signal,
      })
      clearTimeout(timer)

      if (!res.ok) {
        if (res.status === 404)
          throw new Error(`HTTP 404: ${url}`)
        throw new Error(`HTTP ${res.status}: ${url}`)
      }
      let body = await res.text()
      if (body.length < 20)
        throw new Error(`Empty response (${body.length} bytes): ${url}`)

      //Return statement
      return body
    } catch (err) {
      last_err = err
      if (String(err).includes('HTTP 404'))
        break
      if (i < retries) {
        let delay_ms = 500*Math.pow(2, i)
        await new Promise((arg0_r) => setTimeout(arg0_r, delay_ms))
      }
    }
  }

  //Return statement
  throw last_err instanceof Error ? last_err : new Error(String(last_err))
}


/**
 * Extracts all unique `.svg` filenames linked from `worldhistorymaps.com/World/index.htm`.
 *
 * @param {string} arg0_html
 *
 * @returns {string[]}
 */
function parseSvgFilenamesFromIndex (arg0_html: string): string[] {
  //Convert from parameters
  let html = arg0_html

  //Declare local instance variables
  let matches = html.match(/[A-Za-z0-9_-]+\.svg/gi) || []
  let seen = new Set<string>()
  let unique: string[] = []

  //Function body
  for (let i = 0; i < matches.length; i++) {
    let name = matches[i]
    let upper = name.toUpperCase()
    //Skip non-year placeholder template filename (`W.svg`) referenced in index.htm script comments
    if (!/^W[AB]\d{4}\.SVG$/.test(upper))
      continue
    if (!seen.has(upper)) {
      seen.add(upper)
      unique.push(name)
    }
  }
  unique.sort()

  //Return statement
  return unique
}


/**
 * Entry point: downloads `index.htm` and every listed `.svg` into `nelson_raw`.
 *
 * @param {string[]} arg0_argv
 *
 * @returns {Promise<void>}
 */
async function main (arg0_argv: string[]): Promise<void> {
  //Convert from parameters
  let argv = arg0_argv

  //Declare local instance variables
  let concurrency = 6
  let failed: string[] = []
  let force = false
  let defines = FilepathDefines.get()
  let out_dir = defines.root_folders.nelson_raw || path.resolve('F:/Active Projects/Project 1509 - SVEA/histmap/1.data_raw/polities_Nelson')
  let start_ms = Date.now()

  //Function body
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--force')
      force = true
    else if (argv[i] === '--concurrency' && argv[i + 1])
      concurrency = Math.max(1, Math.min(12, Number(argv[++i]) || 6))
  }

  if (!fs.existsSync(out_dir))
    fs.mkdirSync(out_dir, { recursive: true })

  let index_path = path.join(out_dir, 'index.htm')
  let index_html: string
  if (!force && fs.existsSync(index_path) && fs.statSync(index_path).size > 10000) {
    index_html = fs.readFileSync(index_path, 'utf8')
    console.log(`[NelsonDownload] Loaded cached index.htm (${index_html.length} chars) from ${index_path}`)
  } else {
    console.log(`[NelsonDownload] Fetching ${INDEX_URL}...`)
    index_html = await fetchTextWithRetry(INDEX_URL)
    fs.writeFileSync(index_path, index_html, 'utf8')
    console.log(`[NelsonDownload] Saved index.htm (${index_html.length} chars) to ${index_path}`)
  }

  let all_svgs = parseSvgFilenamesFromIndex(index_html)
  let queue: string[] = []
  let skipped = 0

  for (let i = 0; i < all_svgs.length; i++) {
    let fname = all_svgs[i]
    let dest = path.join(out_dir, fname)
    if (!force && fs.existsSync(dest) && fs.statSync(dest).size > 200)
      skipped++
    else
      queue.push(fname)
  }

  console.log(`[NelsonDownload] Found ${all_svgs.length} unique SVGs (${skipped} cached, ${queue.length} to download) -> ${out_dir}`)

  let cursor = 0
  let downloaded = 0

  let worker = async () => {
    for (;;) {
      let idx = cursor++
      if (idx >= queue.length)
        break
      let fname = queue[idx]
      let dest = path.join(out_dir, fname)
      let url = `${BASE_URL}${fname}`
      try {
        let svg_text = await fetchTextWithRetry(url)
        fs.writeFileSync(dest, svg_text, 'utf8')
        downloaded++
        if (downloaded%250 === 0 || downloaded === queue.length) {
          let elapsed = ((Date.now() - start_ms)/1000).toFixed(1)
          console.log(`[NelsonDownload] Progress: ${downloaded + skipped}/${all_svgs.length} (${downloaded} new, ${failed.length} failed) in ${elapsed}s`)
        }
      } catch (err) {
        failed.push(fname)
        console.error(`[NelsonDownload] Failed ${fname}:`, err instanceof Error ? err.message : String(err))
      }
    }
  }

  let workers: Promise<void>[] = []
  for (let i = 0; i < concurrency; i++)
    workers.push(worker())
  await Promise.all(workers)

  let elapsed_s = ((Date.now() - start_ms)/1000).toFixed(1)
  console.log(`[NelsonDownload] Done in ${elapsed_s}s: ${downloaded} downloaded, ${skipped} cached, ${failed.length} failed.`)
  if (failed.length > 0) {
    console.error(`[NelsonDownload] Failed list (${failed.length}): ${failed.slice(0, 20).join(', ')}`)
    process.exitCode = 1
  }
}

main(process.argv.slice(2)).catch((arg0_err) => {
  console.error('[NelsonDownload] Fatal error:', arg0_err)
  process.exitCode = 1
})
