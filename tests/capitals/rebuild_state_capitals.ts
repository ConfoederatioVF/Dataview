import assert from 'assert'
import * as fs from 'fs'
import * as path from 'path'
import { readPackedString } from '../../core/server/stadester_binary_format.ts'
import { loadBinaryStore } from '../../core/server/stadester_compiler.ts'
import { loadCapitalChunks } from '../october26.2/capitals/capital_chunks_manager.ts'

/**
 * Loads exact `[lng, lat]` coordinates for all Stadestér 2.0 keys, preferring float64
 * coordinates from `city_metadata/*.json` and falling back to `hot_index.bin`.
 *
 * @returns {Map<string, [number, number]>}
 */
function loadStadesterCoordsMap (): Map<string, [number, number]> {
  //Declare local instance variables
  let coords_map = new Map<string, [number, number]>()
  let man_dir = path.resolve('data/stadester/stadester_2.0/city_metadata')
  let man_path = path.join(man_dir, 'city_metadata_manifest.json')
  let store = loadBinaryStore('stadester_2.0')

  //Guard clauses
  if (!store)
    throw new Error('Failed to load stadester_2.0 binary store')

  //Function body
  for (let i = 0; i < store.count; i++) {
    let key = readPackedString(store.key_buf, store.key_offsets, i)
    if (key)
      coords_map.set(key, [Number(store.lon[i].toFixed(5)), Number(store.lat[i].toFixed(5))])
  }

  if (fs.existsSync(man_path)) {
    let manifest = JSON.parse(fs.readFileSync(man_path, 'utf-8'))
    let shards = Array.isArray(manifest.shards) ? manifest.shards : []
    for (let i = 0; i < shards.length; i++) {
      let sh_path = path.join(man_dir, shards[i].file)
      if (!fs.existsSync(sh_path))
        continue
      let arr = JSON.parse(fs.readFileSync(sh_path, 'utf-8'))
      if (!Array.isArray(arr))
        continue
      for (let x = 0; x < arr.length; x++) {
        let m = arr[x]
        if (m && m.key && Array.isArray(m.coords) && m.coords.length >= 2 && coords_map.has(m.key)) {
          let lng_n = Number(m.coords[0])
          let lat_n = Number(m.coords[1])
          if (Number.isFinite(lng_n) && Number.isFinite(lat_n))
            coords_map.set(m.key, [lng_n, lat_n])
        }
      }
    }
  }

  //Return statement
  return coords_map
}

/**
 * Rebuilds `data/stadester/state_capitals.json` atomically from the 12 curated chunk files
 * with exact Stadestér 2.0 keys and `[lng, lat]` coordinates.
 *
 * @returns {void}
 */
function rebuildStateCapitals (): void {
  //Declare local instance variables
  let chunks = loadCapitalChunks(path.resolve('tests/capitals/chunks'))
  let coords_map = loadStadesterCoordsMap()
  let out_path = path.resolve('data/stadester/state_capitals.json')
  let sorted_ids = Array.from(chunks.keys()).sort((arg0_a, arg1_b) => arg0_a - arg1_b)
  let state_capitals: Record<string, any> = {}
  let tmp_path = `${out_path}.tmp.${process.pid}.${Date.now()}`
  let total_timeline = 0

  //Guard clauses
  assert.strictEqual(sorted_ids.length, 7835, `Expected 7835 states from chunks, found ${sorted_ids.length}`)

  //Function body
  for (let i = 0; i < sorted_ids.length; i++) {
    let id = sorted_ids[i]
    let entry = chunks.get(id)!
    if (entry.status === 'ACAPITAL' || !entry.timeline || entry.timeline.length === 0) {
      state_capitals[String(id)] = {
        acapital: true,
        fill: entry.fill,
      }
    } else {
      state_capitals[String(id)] = {
        acapital: false,
        fill: entry.fill,
        timeline: entry.timeline.map((arg0_item) => {
          total_timeline++
          let key = arg0_item.key || ''
          let coords = coords_map.get(key)
          assert(key && coords, `Missing Stadestér 2.0 key/coords for state ${id} city '${arg0_item.city}' (${key})`)
          assert(Number.isFinite(coords[0]) && Number.isFinite(coords[1]), `Invalid coords for state ${id} key '${key}'`)
          return {
            city: arg0_item.city,
            coords: [coords[0], coords[1]],
            key,
            start: arg0_item.start,
            start_frac: arg0_item.start_frac,
            stop: arg0_item.stop,
            stop_frac: arg0_item.stop_frac,
          }
        }),
      }
    }
  }

  fs.writeFileSync(tmp_path, JSON.stringify(state_capitals, null, 2) + '\n', 'utf-8')
  fs.renameSync(tmp_path, out_path)
  console.log(`[rebuildStateCapitals] Wrote ${Object.keys(state_capitals).length} states (${total_timeline} timeline entries with 100% key+coords) to ${out_path}`)
}

rebuildStateCapitals()
