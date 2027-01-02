/**
 * CLI script to scrape Wikipedia historical events into plaintext timeline files
 * (`data/0.socials/overlay_graph/overlay_graph_events_{politics,society,science}.txt`).
 *
 * Usage:
 *   npm run compile:overlay-events
 *   node ./scripts/compile_overlay_graph_events.ts --force
 *
 * @module scripts/compile_overlay_graph_events
 */

import { compileOverlayGraphEventsAsync } from '../core/server/overlay_graph_events_compiler.ts'


/**
 * Parses CLI flags and invokes the Wikipedia Events compiler.
 *
 * @param {string[]} arg0_argv
 *
 * @returns {Promise<void>}
 */
async function main (arg0_argv: string[]): Promise<void> {
  //Convert from parameters
  let argv = arg0_argv

  //Declare local instance variables
  let force_refetch = argv.includes('--force')

  //Function body
  console.log('[OverlayGraphEventsCLI] Starting Wikipedia Historical Events compilation...')
  await compileOverlayGraphEventsAsync({ force_refetch })
}

void main(process.argv.slice(2)).catch((arg0_err) => {
  console.error('[OverlayGraphEventsCLI] Fatal error:', arg0_err)
  process.exit(1)
})
