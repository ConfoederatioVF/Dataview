import path from 'path'
import { performance } from 'perf_hooks'
import { loadAndParseLayers, type ParsedDataLayer } from '../core/server/layer_parser.ts'
import {
  compactRasterPackContiguousAsync,
  ensureRasterPackLoaded,
  getRasterPackPaths,
  lookupRasterPackEntry,
} from '../core/server/raster_pack_store.ts'
import {
  buildLookupOptionsFromLayer,
  getRasterStreamingConfig,
  shutdownRasterPyramidWorkersAsync,
  type RasterWireLookupOptions,
} from '../core/server/raster_pyramid_service.ts'
import { buildRasterV2CacheKey, compileRasterV2ToPackAsync } from '../core/server/raster_v2_service.ts'

/**
 * Parses CLI flags (--years=..., --layers=..., --force) for offline DVRS v2 contiguous pack compilation.
 *
 * @param {string[]} arg0_argv
 *
 * @returns {{ force: boolean; layers: string[] | null; years: string[] }}
 */
function parseCliArgs (arg0_argv: string[]): {
  force: boolean
  layers: string[] | null
  years: string[]
} {
  //Convert from parameters
  let argv = arg0_argv

  //Declare local instance variables
  let cfg = getRasterStreamingConfig()
  let force = false
  let layers: string[] | null = null
  let years: string[] = cfg.prewarm_years.map((arg0_y) => String(arg0_y))

  //Function body
  for (let i = 0; i < argv.length; i++) {
    let token = argv[i]
    if (token === '--force') {
      force = true
    } else if (token.startsWith('--years=')) {
      let raw = token.slice('--years='.length).split(',').map((arg0_s) => arg0_s.trim()).filter(Boolean)
      if (raw.length > 0)
        years = raw
    } else if (token.startsWith('--layers=')) {
      let raw = token.slice('--layers='.length).split(',').map((arg0_s) => arg0_s.trim()).filter(Boolean)
      if (raw.length > 0 && !(raw.length === 1 && raw[0] === 'all'))
        layers = raw
    }
  }

  //Return statement
  return { force, layers, years }
}


/**
 * Runs offline parallel compilation of full-4K 0-ULP DVRS v2 frames into the contiguous raster_v2.dvpk pack archive.
 *
 * @returns {Promise<void>}
 */
async function main (): Promise<void> {
  //Declare local instance variables
  let args = parseCliArgs(process.argv.slice(2))
  let cfg = getRasterStreamingConfig()
  let jobs: RasterWireLookupOptions[] = []
  let registry = loadAndParseLayers(path.resolve('./common'))
  let t0 = performance.now()

  //Function body
  ensureRasterPackLoaded()

  let all_layers: ParsedDataLayer[] = []
  let primary_layers = Object.values(registry.layers)
  for (let i = 0; i < primary_layers.length; i++) {
    let l = primary_layers[i]
    if (String(l.type || '').startsWith('vector.'))
      continue
    if (l.sub_layers && l.sub_layers.length > 0) {
      for (let x = 0; x < l.sub_layers.length; x++)
        all_layers.push(l.sub_layers[x])
    } else {
      all_layers.push(l)
    }
  }

  if (args.layers) {
    let allowed = new Set(args.layers)
    all_layers = all_layers.filter((arg0_l) => allowed.has(arg0_l.id))
  }

  //Put population_total first so worker mask caches stay warm
  all_layers.sort((arg0_a, arg1_b) => {
    if (arg0_a.id === 'population_total')
      return -1
    if (arg1_b.id === 'population_total')
      return 1
    return arg0_a.id.localeCompare(arg1_b.id)
  })

  for (let y_idx = 0; y_idx < args.years.length; y_idx++) {
    let yr = args.years[y_idx]
    for (let i = 0; i < all_layers.length; i++) {
      let layer = all_layers[i]
      let default_sels: Record<string, string> = {}
      let sel_variants: Array<Record<string, string>> = []

      if (layer.variable_selectors) {
        let sks = Object.keys(layer.variable_selectors)
        for (let x = 0; x < sks.length; x++) {
          let sk = sks[x]
          let opt_keys = Object.keys(layer.variable_selectors[sk]?.options || {})
          if (opt_keys.length > 0)
            default_sels[sk] = opt_keys.includes('annual') ? 'annual' : opt_keys[0]
        }
        if (layer.sync_month_with_timeline && layer.variable_selectors.month?.options?.['01'])
          sel_variants.push({ ...default_sels, month: '01' })
        sel_variants.push(default_sels)
      } else {
        sel_variants.push({})
      }

      let seen_paths = new Set<string>()
      for (let v_idx = 0; v_idx < sel_variants.length; v_idx++) {
        let sels = sel_variants[v_idx]
        let sks = Object.keys(sels).sort()
        let file_path: string | undefined = undefined
        if (sks.length > 0) {
          let combo = sks.map((arg0_k) => `${arg0_k}=${sels[arg0_k]}`).join(':')
          file_path = registry.file_cache.get(`${layer.id}:${combo}:${yr}`)
          if (!file_path) {
            let vals = sks.map((arg0_k) => sels[arg0_k]).join(':')
            file_path = registry.file_cache.get(`${layer.id}:${vals}:${yr}`)
          }
        }
        if (!file_path)
          file_path = registry.file_cache.get(`${layer.id}:${yr}`)

        if (!file_path || seen_paths.has(file_path))
          continue
        seen_paths.add(file_path)

        let lookup = buildLookupOptionsFromLayer(registry, layer.id, yr, sels, file_path)
        lookup.lod = 'full'
        let cache_key = buildRasterV2CacheKey(lookup, cfg.stripe_count)
        if (!args.force && lookupRasterPackEntry(cache_key))
          continue
        jobs.push(lookup)
      }
    }
  }

  let paths = getRasterPackPaths()
  console.log(
    `[CompileRasterPacks] Pack=${paths.data_path} | Existing=${paths.entry_count} | Pending=${jobs.length} | Years=[${args.years.join(', ')}]`
  )

  let compiled_count = 0
  let total_bytes = 0
  let concurrency = Math.max(1, Math.min(cfg.compile_concurrency, jobs.length))
  let cursor = 0

  let workers: Promise<void>[] = []
  for (let w = 0; w < concurrency; w++) {
    workers.push((async () => {
      for (; cursor < jobs.length; ) {
        let job = jobs[cursor++]
        let t_job = performance.now()
        let res = await compileRasterV2ToPackAsync(job, 'high')
        if (res) {
          compiled_count++
          total_bytes += res.buffer.length
          let mb = (res.buffer.length/1048576).toFixed(2).replace('.', ',')
          let ms = (performance.now() - t_job).toFixed(0)
          console.log(
            `  [${compiled_count}/${jobs.length}] ${job.layer_id.padEnd(24)} yr=${job.year.padStart(5)} | codec=${res.codec} | ${mb} MB | ${ms} ms`
          )
        }
      }
    })())
  }

  await Promise.all(workers)
  await shutdownRasterPyramidWorkersAsync()

  if (compiled_count > 0) {
    let compacted = await compactRasterPackContiguousAsync()
    let c_mb = (compacted.bytes/1048576).toFixed(2).replace('.', ',')
    console.log(`[CompileRasterPacks] Preallocated contiguous pack: ${compacted.entry_count} entries (${c_mb} MB).`)
  }

  let elapsed_s = ((performance.now() - t0)/1000).toFixed(1).replace('.', ',')
  let total_mb = (total_bytes/1048576).toFixed(2).replace('.', ',')
  console.log(
    `[CompileRasterPacks] Complete: ${compiled_count} frames packed (${total_mb} MB) in ${elapsed_s} s.`
  )
}

main().catch((arg0_err) => {
  console.error('[CompileRasterPacks] Fatal error:', arg0_err)
  process.exit(1)
})
