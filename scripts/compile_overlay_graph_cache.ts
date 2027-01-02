/**
 * CLI script to prebake Overlay Graph caches (`defacto`, `dejure`, Stadestér cities,
 * world totals, population pyramids, sectoral breakdowns, and historical events)
 * into `data/0.socials/overlay_graph/` for smooth 60 FPS Timelapse playback.
 *
 * Usage:
 *   npm run compile:overlay-graph
 *   node ./scripts/compile_overlay_graph_cache.ts --borders defacto --stadester stadester_2.0
 *   node ./scripts/compile_overlay_graph_cache.ts --pyramids-only
 *   node ./scripts/compile_overlay_graph_cache.ts --sectors-only
 *
 * @module scripts/compile_overlay_graph_cache
 */

import {
  OVERLAY_GRAPH_REGION_PRESET_IDS,
  normaliseOverlayGraphRegionPreset,
  type OverlayGraphRegionPresetId,
} from '../core/framework/geopng/types.ts'
import {
  compileOverlayGraphAll,
  type CompileOverlayGraphOptions,
} from '../core/server/overlay_graph_compiler.ts'
import { compileOverlayGraphEventsAsync } from '../core/server/overlay_graph_events_compiler.ts'
import { compileOverlayGraphPyramidsAsync } from '../core/server/overlay_graph_pyramids_compiler.ts'
import { compileRegionalOverlayGraphAllAsync } from '../core/server/overlay_graph_regional_compiler.ts'
import { compileOverlayGraphSectorsAsync } from '../core/server/overlay_graph_sectors_compiler.ts'
import { compileOverlayGraphWorldTotals } from '../core/server/overlay_graph_world_totals_compiler.ts'
import { shutdownRasterCubeWorkersAsync } from '../core/server/raster_cube_service.ts'
import type { OverlayGraphCacheBorderMode } from '../core/server/overlay_graph_cache_types.ts'


/**
 * Parses CLI flags and invokes the Overlay Graph cache compilers.
 *
 * @param {string[]} arg0_argv
 *
 * @returns {Promise<void>}
 */
async function main (arg0_argv: string[]): Promise<void> {
  //Convert from parameters
  let argv = arg0_argv

  //Declare local instance variables
  let events_only = false
  let opts: CompileOverlayGraphOptions = {}
  let pyramids_only = false
  let region_targets: OverlayGraphRegionPresetId[] | null = null
  let sectors_only = false
  let start_ms = Date.now()
  let world_only = false

  //Function body
  for (let i = 0; i < argv.length; i++) {
    let tok = argv[i]
    if (tok === '--borders' && argv[i + 1]) {
      let val = argv[++i].toLowerCase().trim()
      if (val === 'defacto')
        opts.borders = ['defacto'] as OverlayGraphCacheBorderMode[]
      else if (val === 'dejure')
        opts.borders = ['dejure'] as OverlayGraphCacheBorderMode[]
      else
        opts.borders = ['defacto', 'dejure'] as OverlayGraphCacheBorderMode[]
    } else if (tok === '--region' && argv[i + 1]) {
      let raw_r = argv[++i].toLowerCase().trim()
      if (raw_r === 'presets' || raw_r === 'regional') {
        region_targets = OVERLAY_GRAPH_REGION_PRESET_IDS.filter((arg0_id) => arg0_id !== 'world')
      } else {
        region_targets = raw_r
          .split(',')
          .map((arg0_tok) => normaliseOverlayGraphRegionPreset(arg0_tok))
          .filter((arg0_id) => arg0_id !== 'world')
      }
    } else if (tok === '--stadester' && argv[i + 1]) {
      opts.stadester_dataset = argv[++i].trim()
    } else if (tok === '--cities-only') {
      opts.cities_only = true
    } else if (tok === '--polities-only') {
      opts.polities_only = true
    } else if (tok === '--world-only') {
      world_only = true
    } else if (tok === '--pyramids-only') {
      pyramids_only = true
    } else if (tok === '--sectors-only') {
      sectors_only = true
    } else if (tok === '--events-only') {
      events_only = true
    } else if (tok === '--force') {
      opts.force = true
    }
  }

  console.log('[OverlayGraphCLI] Starting prebaked Overlay Graph compilation...')
  try {
    if (region_targets && region_targets.length > 0) {
      await compileRegionalOverlayGraphAllAsync({
        borders: opts.borders,
        cities_only: opts.cities_only,
        polities_only: opts.polities_only,
        pyramids_only,
        regions: region_targets,
        sectors_only,
        stadester_dataset: opts.stadester_dataset,
        totals_only: world_only,
      })
    } else if (world_only) {
      compileOverlayGraphWorldTotals()
    } else if (pyramids_only) {
      await compileOverlayGraphPyramidsAsync(opts.borders)
    } else if (sectors_only) {
      await compileOverlayGraphSectorsAsync(opts.borders)
    } else if (events_only) {
      await compileOverlayGraphEventsAsync({ force_refetch: opts.force })
    } else {
      compileOverlayGraphAll(opts)
      if (!opts.cities_only && !opts.polities_only) {
        compileOverlayGraphWorldTotals()
        await compileOverlayGraphPyramidsAsync(opts.borders)
        await compileOverlayGraphSectorsAsync(opts.borders)
      }
    }
  } finally {
    await shutdownRasterCubeWorkersAsync()
  }

  console.log(`[OverlayGraphCLI] Complete in ${((Date.now() - start_ms)/1000).toFixed(1)}s.`)
}

void main(process.argv.slice(2)).catch((arg0_err) => {
  console.error('[OverlayGraphCLI] Fatal error:', arg0_err)
  process.exit(1)
})
