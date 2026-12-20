/**
 * CLI script to prebake Overlay Graph caches (`defacto`, `dejure`, and Stadestér cities)
 * into `data/overlay_graph/` for smooth 60 FPS Timelapse playback.
 *
 * Usage:
 *   npm run compile:overlay-graph
 *   node ./scripts/compile_overlay_graph_cache.ts --borders defacto --stadester stadester_2.0
 *
 * @module scripts/compile_overlay_graph_cache
 */

import {
  compileOverlayGraphAll,
  type CompileOverlayGraphOptions,
} from '../core/server/overlay_graph_compiler.ts'
import { compileOverlayGraphWorldTotals } from '../core/server/overlay_graph_world_totals_compiler.ts'
import type { OverlayGraphCacheBorderMode } from '../core/server/overlay_graph_cache_types.ts'


/**
 * Parses CLI flags and invokes the Overlay Graph cache compiler.
 *
 * @param {string[]} arg0_argv
 *
 * @returns {void}
 */
function main (arg0_argv: string[]): void {
  //Convert from parameters
  let argv = arg0_argv

  //Declare local instance variables
  let opts: CompileOverlayGraphOptions = {}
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
    } else if (tok === '--stadester' && argv[i + 1]) {
      opts.stadester_dataset = argv[++i].trim()
    } else if (tok === '--cities-only') {
      opts.cities_only = true
    } else if (tok === '--polities-only') {
      opts.polities_only = true
    } else if (tok === '--world-only') {
      world_only = true
    } else if (tok === '--force') {
      opts.force = true
    }
  }

  console.log('[OverlayGraphCLI] Starting prebaked Overlay Graph compilation...')
  if (world_only) {
    compileOverlayGraphWorldTotals()
  } else {
    compileOverlayGraphAll(opts)
    if (!opts.cities_only && !opts.polities_only)
      compileOverlayGraphWorldTotals()
  }
  console.log(`[OverlayGraphCLI] Complete in ${((Date.now() - start_ms)/1000).toFixed(1)}s.`)
}

main(process.argv.slice(2))
