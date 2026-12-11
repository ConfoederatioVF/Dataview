import fs from 'fs'
import path from 'path'
import { getBinaryDatasetStore } from '../core/server/stadester_loader.ts'
import {
  getBinaryAuthoritativeCapitalsAtYear,
  queryBinaryCitiesAtYear,
} from '../core/server/stadester_binary_queries.ts'

let CONTRACT_PATH = 'f:/Active Projects/Project 1509 - SVEA/tests/alignment/STEERING_CONTRACT.json5'
let EXPORT_DIR = 'f:/Active Projects/Project 1509 - SVEA/tests/uud_audit/live_panel_exports'

/**
 * Generates deterministic pseudo-random sample panels across 14 regions x 10 epochs when --include-random is passed.
 *
 * @param {number} arg0_count
 *
 * @returns {Array<any>}
 */
let buildRandomPanels = function (arg0_count: number, arg1_canonical_set?: Set<string>): any[] {
  //Convert from parameters
  let canonical_set = arg1_canonical_set || new Set<string>()
  let count = arg0_count

  //Declare local instance variables
  let candidates = [
    { region: '01_centaur', bbox: [-105.0, -72.0, 29.0, 44.0] },
    { region: '02_polaris', bbox: [28.0, 48.0, 50.0, 60.0] },
    { region: '03_preta', bbox: [-72.0, -42.0, -28.0, -5.0] },
    { region: '04_jade', bbox: [108.0, 122.0, 22.0, 39.0] },
    { region: '05_indus', bbox: [71.0, 88.0, 14.0, 32.0] },
    { region: '06_castle', bbox: [126.0, 141.0, 32.0, 40.0] },
    { region: '07_mandala', bbox: [98.0, 122.0, -8.0, 18.0] },
    { region: '08_saray', bbox: [52.0, 76.0, 38.0, 48.0] },
    { region: '09_handbook', bbox: [32.0, 54.0, 25.0, 38.0] },
    { region: '10_magnetic', bbox: [-4.0, 22.0, 39.0, 54.0] },
    { region: '11_quipu', bbox: [-79.0, -66.0, -18.0, -2.0] },
    { region: '12_jaguar', bbox: [-101.0, -88.0, 14.5, 22.0] },
    { region: '13_austral', bbox: [138.0, 154.0, -39.0, -24.0] },
    { region: '14_nicethi', bbox: [26.0, 42.0, -18.0, 14.0] },
  ]
  let epochs = [-8000, -2000, -588, 100, 1000, 1300, 1532, 1814, 1950, 2025]
  let picked: any[] = []
  let seed = Date.now()
  let used_pairs = new Set<string>()

  //Function body
  for (let attempt = 0; picked.length < count && attempt < 500; attempt++) {
    seed = (seed*1664525 + 1013904223) >>> 0
    let c = candidates[seed % candidates.length]
    seed = (seed*1664525 + 1013904223) >>> 0
    let y = epochs[seed % epochs.length]
    let pair_key = `${c.region}|${y}`
    if (used_pairs.has(pair_key)) continue
    if (attempt < 350 && canonical_set.has(pair_key)) continue
    used_pairs.add(pair_key)
    let idx = picked.length + 1
    picked.push({
      id: `rand_${String(idx).padStart(2, '0')}_${c.region}_${y < 0 ? `${Math.abs(y)}bc` : `${y}ad`}`,
      bbox: c.bbox,
      year: y,
      region: c.region,
      title: `Random Spot Check (${c.region}, ${y < 0 ? `${Math.abs(y)} BC` : `${y} AD`})`,
      is_random: true,
    })
  }

  //Return statement
  return picked
}

/**
 * Exports live-Dataview binary query results for requested canonical/random steering panels.
 */
let runExport = function (): void {
  //Declare local instance variables
  let contract = JSON.parse(fs.readFileSync(CONTRACT_PATH, 'utf8'))
  let include_random = process.argv.includes('--include-random')
  let no_prune_rand = process.argv.includes('--no-prune-rand')
  let output_dir = EXPORT_DIR
  let panel_filter: Set<string> | null = null
  let panel_spec_path = ''

  //Function body
  for (let arg of process.argv.slice(2)) {
    if (arg.startsWith('--panels=')) {
      panel_filter = new Set(arg.slice(9).split(',').map((arg0_s: string) => arg0_s.trim()).filter(Boolean))
    } else if (arg.startsWith('--output-dir=')) {
      output_dir = arg.slice(13).trim() || EXPORT_DIR
    } else if (arg.startsWith('--panel-spec=')) {
      panel_spec_path = arg.slice(13).trim()
    }
  }

  let store = getBinaryDatasetStore('stadester_2.0')
  if (!store) {
    console.error('[ExportLivePanels] Binary store stadester_2.0 failed to load')
    process.exit(1)
  }

  let panels: any[] = []
  if (panel_spec_path) {
    let raw_spec = JSON.parse(fs.readFileSync(panel_spec_path, 'utf8'))
    panels = Array.isArray(raw_spec) ? raw_spec : (Array.isArray(raw_spec.panels) ? raw_spec.panels : [])
  } else {
    panels = [...contract.canonical_panels]
    if (include_random) {
      let canonical_set = new Set<string>(
        contract.canonical_panels.map((arg0_p: any) => `${arg0_p.region}|${arg0_p.year}`)
      )
      panels.push(...buildRandomPanels(Number(contract.random_panel_count || 6), canonical_set))
    }
  }
  if (panel_filter)
    panels = panels.filter((arg0_p) => panel_filter!.has(arg0_p.id))

  fs.mkdirSync(output_dir, { recursive: true })
  if (include_random && !panel_filter && !no_prune_rand && !panel_spec_path) {
    for (let existing of fs.readdirSync(output_dir)) {
      if (existing.startsWith('rand_') && existing.endsWith('.json')) {
        fs.unlinkSync(path.join(output_dir, existing))
      }
    }
  }

  for (let pan of panels) {
    let yr = Number(pan.year)
    let [west, east, south, north] = pan.bbox.map(Number)
    let auth_caps = getBinaryAuthoritativeCapitalsAtYear(store, yr, 1, 1, 'defacto_borders')
    let raw_cities = queryBinaryCitiesAtYear(
      store,
      'stadester_2.0',
      yr,
      {
        bbox: [west, south, east, north],
        dataset: 'stadester_2.0',
        max_cities: 250000,
        preserve_capitals: true,
      },
      auth_caps
    )
    let hashStr = (arg0_s: string): number => {
      let h = 2166136261
      for (let ci = 0; ci < arg0_s.length; ci++) {
        h ^= arg0_s.charCodeAt(ci)
        h = Math.imul(h, 16777619) >>> 0
      }
      return h
    }

    let cities = raw_cities
    if (raw_cities.length > 20000) {
      let sorted_cities = [...raw_cities].sort((a, b) => (Number(b.population) || 0) - (Number(a.population) || 0))
      let kept_keys = new Set<string>()
      let top_keep: typeof raw_cities = []
      for (let c of sorted_cities) {
        if (c.isCapital && top_keep.length < 20000) {
          top_keep.push(c)
          kept_keys.add(String(c.key || `${c.name}_${c.coords[0]}_${c.coords[1]}`))
        }
      }
      for (let c of sorted_cities) {
        if (top_keep.length >= 2500) break
        let ck = String(c.key || `${c.name}_${c.coords[0]}_${c.coords[1]}`)
        if (!kept_keys.has(ck)) {
          top_keep.push(c)
          kept_keys.add(ck)
        }
      }
      let tail = sorted_cities.filter((arg0_c) => !kept_keys.has(String(arg0_c.key || `${arg0_c.name}_${arg0_c.coords[0]}_${arg0_c.coords[1]}`)))
      let cols = 48
      let rows = 36
      let span_lng = Math.max(1e-6, east - west)
      let span_lat = Math.max(1e-6, north - south)
      let cells = new Map<number, typeof raw_cities>()
      for (let tc of tail) {
        let cx = Math.max(0, Math.min(cols - 1, Math.floor(((Number(tc.coords[1]) - west)/span_lng)*cols)))
        let cy = Math.max(0, Math.min(rows - 1, Math.floor(((Number(tc.coords[0]) - south)/span_lat)*rows)))
        let cid = cy*cols + cx
        let arr = cells.get(cid)
        if (!arr) {
          arr = []
          cells.set(cid, arr)
        }
        arr.push(tc)
      }
      let need_tail = Math.max(0, 20000 - top_keep.length)
      let tail_total = Math.max(1, tail.length)
      let sorted_cell_ids = Array.from(cells.keys()).sort((a, b) => a - b)
      let kept_tail: typeof raw_cities = []
      let overflow_pool: Array<{ c: typeof raw_cities[number]; h: number }> = []

      // Proportional density-preserving stratified sampling per cell
      for (let cid of sorted_cell_ids) {
        let arr = cells.get(cid)!
        let quota = Math.min(arr.length, Math.max(1, Math.round((arr.length*need_tail)/tail_total)))
        let ordered: typeof raw_cities = [arr[0]]
        if (arr.length > 1) {
          let rest = arr.slice(1).map((arg0_c) => ({
            c: arg0_c,
            h: hashStr(String(arg0_c.key || arg0_c.name || '')),
          })).sort((a, b) => a.h - b.h).map((arg0_x) => arg0_x.c)
          ordered.push(...rest)
        }
        for (let qi = 0; qi < ordered.length; qi++) {
          if (qi < quota) kept_tail.push(ordered[qi])
          else overflow_pool.push({ c: ordered[qi], h: hashStr(String(ordered[qi].key || ordered[qi].name || '')) })
        }
      }

      if (kept_tail.length > need_tail) {
        kept_tail = kept_tail
          .map((arg0_c, arg1_i) => ({ c: arg0_c, s: arg1_i === 0 ? 0 : hashStr(String(arg0_c.key || arg0_c.name || '')) }))
          .sort((a, b) => a.s - b.s)
          .slice(0, need_tail)
          .map((arg0_x) => arg0_x.c)
      } else if (kept_tail.length < need_tail && overflow_pool.length > 0) {
        overflow_pool.sort((a, b) => a.h - b.h)
        for (let ox of overflow_pool) {
          if (kept_tail.length >= need_tail) break
          kept_tail.push(ox.c)
        }
      }
      cities = top_keep.concat(kept_tail)
    }

    let pad_x = Math.max(1e-6, east - west)*0.028
    let pad_y = Math.max(1e-6, north - south)*0.034
    let raw_bleed = queryBinaryCitiesAtYear(
      store,
      'stadester_2.0',
      yr,
      {
        bbox: [
          Math.max(-180, west - pad_x),
          Math.max(-90, south - pad_y),
          Math.min(180, east + pad_x),
          Math.min(90, north + pad_y),
        ],
        dataset: 'stadester_2.0',
        max_cities: 250000,
        preserve_capitals: false,
      },
      auth_caps
    )
    let bleed_filtered = raw_bleed.filter((arg0_c) => {
      let b_lat = Number(arg0_c.coords[0])
      let b_lng = Number(arg0_c.coords[1])
      return b_lng < west || b_lng > east || b_lat < south || b_lat > north
    })
    if (raw_cities.length > 20000) {
      let sample_rate = cities.length/Math.max(1, raw_cities.length)
      bleed_filtered = bleed_filtered.filter(
        (arg0_c) => (hashStr(String(arg0_c.key || arg0_c.name || '')) % 10000)/10000 < sample_rate
      )
    }
    if (bleed_filtered.length > 2500) {
      bleed_filtered = bleed_filtered
        .map((arg0_c) => ({ c: arg0_c, h: hashStr(String(arg0_c.key || arg0_c.name || '')) }))
        .sort((a, b) => a.h - b.h)
        .slice(0, 2500)
        .map((arg0_x) => arg0_x.c)
    }
    let bleed_points = bleed_filtered.map((arg0_c) => ({
      lat: arg0_c.coords[0],
      lng: arg0_c.coords[1],
      population: arg0_c.population,
    }))

    let out_payload = {
      panel_id: pan.id,
      title: pan.title,
      year: yr,
      region: pan.region,
      bbox: [west, east, south, north],
      raw_total_active_in_bbox: raw_cities.length,
      total_active_in_bbox: cities.length,
      binary_total_entries: store.count,
      bleed_points: bleed_points,
      points: cities.map((arg0_c) => ({
        key: arg0_c.key,
        name: arg0_c.name,
        population: arg0_c.population,
        lat: arg0_c.coords[0],
        lng: arg0_c.coords[1],
        country: arg0_c.country || '',
        isCapital: Boolean(arg0_c.isCapital),
      })),
    }

    fs.writeFileSync(path.join(output_dir, `${pan.id}.json`), JSON.stringify(out_payload), 'utf8')
    console.log(`[ExportLivePanels] ${pan.id}: ${cities.length} active (binary_total=${store.count})`)
  }
}

runExport()
