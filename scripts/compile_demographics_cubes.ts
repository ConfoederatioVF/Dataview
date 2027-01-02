import fs from 'fs'
import os from 'os'
import path from 'path'
import { getOptimisationConfig } from '../core/framework/config/optimisation.ts'
import {
  AGE_COHORTS,
  BAKED_DEMOGRAPHICS_PATH,
  BAKED_SECTORS_PATH,
  CUBES_CACHE_DIR,
  SECTOR_KEYS,
  getAvailableDemographicYears,
  getAvailableSectorYears,
  getCubeFilePath,
  getDemographicSourceMaxMtimeAsync,
  getOrBuildRasterCubeAsync,
  getSectorSourceMaxMtimeAsync,
  shutdownRasterCubeWorkersAsync,
} from '../core/server/raster_cube_service.ts'
import { readRasterCubeHeaderAsync, type RasterCubeKind } from '../core/server/raster_cube_format.ts'
import { BMP_CACHE_DIR } from '../core/server/raster_bmp_cache.ts'

/**
 * Computes exact rounded DemographicCohortResult from global Float64 channel sums.
 */
function formatGlobalDemographic (
  arg0_sums: Float64Array,
  arg1_src_mtime: number,
  arg2_config_sig: string
): Record<string, any> {
  //Convert from parameters
  let config_sig = arg2_config_sig
  let src_mtime = arg1_src_mtime
  let sums = arg0_sums

  //Declare local instance variables
  let female_map: Record<string, number> = {}
  let male_map: Record<string, number> = {}
  let num_cohorts = AGE_COHORTS.length
  let old_count = 0
  let total_female = 0
  let total_male = 0
  let working_count = 0

  //Function body
  for (let i = 0; i < num_cohorts; i++) {
    let cid = AGE_COHORTS[i]
    let f_thousands = Math.round(((sums[i] || 0)/1000)*10)/10
    let m_thousands = Math.round(((sums[num_cohorts + i] || 0)/1000)*10)/10
    female_map[cid] = f_thousands
    male_map[cid] = m_thousands
    total_female += f_thousands
    total_male += m_thousands

    let tot = f_thousands + m_thousands
    if (i >= 14)
      old_count += tot
    else if (i >= 4)
      working_count += tot
  }

  let sex_ratio = total_female > 0 ? Math.round((total_male/total_female)*1000)/1000 : 1.0
  let oadr = working_count > 0 ? Math.round((old_count/working_count)*1000)/10 : 15.0

  //Return statement
  return {
    configSig: config_sig,
    country: 'Global',
    dependencyRatio: oadr,
    female: female_map,
    lastModified: src_mtime > 0 ? src_mtime : Date.now(),
    male: male_map,
    oldAgeDependencyRatio: oadr,
    sexRatio: sex_ratio,
    totalFemale: Math.round(total_female*10)/10,
    totalMale: Math.round(total_male*10)/10,
  }
}

/**
 * Computes exact rounded global sector percentage shares from Float64 channel sums.
 */
function formatGlobalSector (
  arg0_sums: Float64Array,
  arg1_src_mtime: number,
  arg2_config_sig: string
): Record<string, any> {
  //Convert from parameters
  let config_sig = arg2_config_sig
  let src_mtime = arg1_src_mtime
  let sums = arg0_sums

  //Declare local instance variables
  let active_workforce = (sums[0] || 0) + (sums[1] || 0) + (sums[2] || 0) + (sums[3] || 0)
  let not_in_work_denom = active_workforce + (sums[4] || 0)
  let out: Record<string, any> = {}

  //Function body
  for (let i = 0; i < SECTOR_KEYS.length; i++) {
    let s = SECTOR_KEYS[i]
    if (s === 'not_in_work') {
      out[s] = not_in_work_denom > 0 ? Math.round(((sums[i] || 0)/not_in_work_denom)*1000)/10 : 0
    } else {
      out[s] = active_workforce > 0 ? Math.round(((sums[i] || 0)/active_workforce)*1000)/10 : 25.0
    }
  }
  out.lastModified = src_mtime > 0 ? src_mtime : Date.now()
  out.configSig = config_sig

  //Return statement
  return out
}

/**
 * Compiles missing or stale .dvcube files and refreshes baked global demographics/sectors JSONs.
 */
async function main (): Promise<void> {
  //Declare local instance variables
  let args = process.argv.slice(2)
  let force = args.includes('--force')
  let kind_arg = 'all'
  let kind_idx = args.indexOf('--kind')
  let opt = getOptimisationConfig()
  let prune_legacy = args.includes('--prune-legacy-bmp')
  let specific_years: number[] | null = null
  let years_idx = args.indexOf('--years')
  let yield_ms = opt.config.resource_limits?.compiler_yield_ms ?? 15

  //Function body
  if (kind_idx !== -1 && args[kind_idx + 1])
    kind_arg = args[kind_idx + 1].toLowerCase().trim()
  if (years_idx !== -1 && args[years_idx + 1]) {
    specific_years = args[years_idx + 1]
      .split(',')
      .map((arg0_y) => parseInt(arg0_y.trim(), 10))
      .filter((arg0_y) => !Number.isNaN(arg0_y))
  }

  if (opt.config.resource_limits?.compiler_below_normal_priority) {
    try {
      os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL)
    } catch {}
  }

  if (!fs.existsSync(CUBES_CACHE_DIR))
    fs.mkdirSync(CUBES_CACHE_DIR, { recursive: true })

  let baked_demo: Record<string, any> = {}
  let baked_sec: Record<string, any> = {}
  if (fs.existsSync(BAKED_DEMOGRAPHICS_PATH)) {
    try {
      baked_demo = JSON.parse(fs.readFileSync(BAKED_DEMOGRAPHICS_PATH, 'utf8'))
    } catch {}
  }
  if (fs.existsSync(BAKED_SECTORS_PATH)) {
    try {
      baked_sec = JSON.parse(fs.readFileSync(BAKED_SECTORS_PATH, 'utf8'))
    } catch {}
  }

  let kinds: RasterCubeKind[] = kind_arg === 'demographics'
    ? ['demographics']
    : kind_arg === 'sectors'
      ? ['sectors']
      : ['demographics', 'sectors']

  let t_all = performance.now()
  let compiled_total = 0
  let skipped_total = 0

  for (let k_idx = 0; k_idx < kinds.length; k_idx++) {
    let kind = kinds[k_idx]
    let avail_years = kind === 'sectors' ? getAvailableSectorYears() : getAvailableDemographicYears()
    let target_years = specific_years || avail_years
    let expected_ch = kind === 'sectors' ? SECTOR_KEYS.length : AGE_COHORTS.length*2

    console.log(`[CompileCubes] Processing ${target_years.length} ${kind} years (target ${opt.width}x${opt.height}, method=${opt.method})...`)
    let t_kind = performance.now()
    let compiled_kind = 0
    let skipped_kind = 0

    for (let i = 0; i < target_years.length; i++) {
      let yr = target_years[i]
      let yr_str = String(yr)
      let cube_path = getCubeFilePath(kind, yr)
      let src_mtime = kind === 'sectors'
        ? await getSectorSourceMaxMtimeAsync(yr, true)
        : await getDemographicSourceMaxMtimeAsync(yr, true)

      let hdr = force ? null : await readRasterCubeHeaderAsync(cube_path, expected_ch)
      let is_fresh = Boolean(
        hdr &&
        hdr.width === opt.width &&
        hdr.height === opt.height &&
        hdr.method === opt.method &&
        (src_mtime <= 0 || hdr.source_max_mtime_ms >= src_mtime)
      )

      let global_sums: Float64Array | null = null
      if (is_fresh && hdr) {
        global_sums = hdr.global_sums
        skipped_kind++
        skipped_total++
      } else {
        let t_yr0 = performance.now()
        let cube = await getOrBuildRasterCubeAsync({
          force_refresh: true,
          kind,
          priority: 'low',
          year: yr,
        })
        if (cube) {
          global_sums = cube.global_sums
          compiled_kind++
          compiled_total++
          console.log(`[CompileCubes] Built ${kind} ${yr} in ${(performance.now() - t_yr0).toFixed(0)} ms (${i + 1}/${target_years.length})`)
        }
        if (yield_ms > 0)
          await new Promise((arg0_res) => setTimeout(arg0_res, yield_ms))
      }

      if (global_sums) {
        if (kind === 'demographics') {
          let existing = baked_demo[yr_str]
          let need_bake = !existing ||
            existing.configSig !== opt.rasterConfigSig ||
            (src_mtime > 0 && src_mtime > (existing.lastModified || 0)) ||
            !is_fresh
          if (need_bake)
            baked_demo[yr_str] = formatGlobalDemographic(global_sums, src_mtime, opt.rasterConfigSig)
        } else {
          let existing = baked_sec[yr_str]
          let need_bake = !existing ||
            existing.configSig !== opt.rasterConfigSig ||
            (src_mtime > 0 && src_mtime > (existing.lastModified || 0)) ||
            !is_fresh
          if (need_bake)
            baked_sec[yr_str] = formatGlobalSector(global_sums, src_mtime, opt.rasterConfigSig)
        }
      }
    }

    if (kind === 'demographics') {
      let tmp_d = `${BAKED_DEMOGRAPHICS_PATH}.${process.pid}.tmp`
      await fs.promises.writeFile(tmp_d, JSON.stringify(baked_demo, null, 2), 'utf8')
      await fs.promises.rename(tmp_d, BAKED_DEMOGRAPHICS_PATH)
    } else {
      let tmp_s = `${BAKED_SECTORS_PATH}.${process.pid}.tmp`
      await fs.promises.writeFile(tmp_s, JSON.stringify(baked_sec, null, 2), 'utf8')
      await fs.promises.rename(tmp_s, BAKED_SECTORS_PATH)
    }

    console.log(`[CompileCubes] Finished ${kind}: compiled=${compiled_kind}, skipped=${skipped_kind}, elapsed=${((performance.now() - t_kind)/1000).toFixed(1)} s`)
  }

  if (prune_legacy && fs.existsSync(BMP_CACHE_DIR)) {
    let entries = await fs.promises.readdir(BMP_CACHE_DIR)
    let removed = 0
    for (let i = 0; i < entries.length; i++) {
      let fn = entries[i]
      if (fn.endsWith('.bmp')) {
        await fs.promises.unlink(path.join(BMP_CACHE_DIR, fn)).catch(() => {})
        removed++
      }
    }
    console.log(`[CompileCubes] Pruned ${removed} legacy .bmp cache files.`)
  }

  await shutdownRasterCubeWorkersAsync()
  console.log(`[CompileCubes] All done: compiled=${compiled_total}, skipped=${skipped_total}, total=${((performance.now() - t_all)/1000).toFixed(1)} s`)
}

main().catch(async (arg0_err) => {
  console.error('[CompileCubes] Fatal error:', arg0_err)
  await shutdownRasterCubeWorkersAsync()
  process.exit(1)
})
