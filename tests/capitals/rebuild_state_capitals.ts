import assert from 'assert'
import * as fs from 'fs'
import * as path from 'path'
import { UfDate } from '../../core/framework/utils/uf_date.ts'
import { parseNaissanceKeyframes } from '../../core/server/atlas_naissance_loader.ts'
import { readPackedString } from '../../core/server/stadester_binary_format.ts'
import { loadBinaryStore } from '../../core/server/stadester_compiler.ts'
import { loadCapitalChunks } from '../october26.2/capitals/capital_chunks_manager.ts'

interface CoverageSegment {
  end_frac: number
  has_geom: boolean
  start_frac: number
}

interface GridPolyEntry {
  bbox: [number, number, number, number]
  end_frac: number
  holes: number[][][]
  outer: number[][]
  sid: number
  start_frac: number
}

interface NaissanceCoverageIndex {
  grid: Map<string, GridPolyEntry[]>
  state_segs: Map<number, CoverageSegment[]>
}

/**
 * Formats a fractional year into `YYYY.M.D` string compatible with `state_capitals.json`.
 *
 * @param {number} arg0_year_frac
 *
 * @returns {string}
 */
function formatFracToDateString (arg0_year_frac: number): string {
  //Convert from parameters
  let year_frac = arg0_year_frac

  //Declare local instance variables
  let d = UfDate.fromFractionalYear(year_frac)
  let day = Math.max(1, Math.min(31, Number(d.day) || 1))
  let month = Math.max(1, Math.min(12, Number(d.month) || 1))
  let year = Number(d.year) || 0

  //Return statement
  return `${year}.${month}.${day}`
}

/**
 * Computes `[min_lon, min_lat, max_lon, max_lat]` bounding box for a single coordinate ring.
 *
 * @param {number[][]} arg0_ring
 *
 * @returns {[number, number, number, number]}
 */
function getRingBBox (arg0_ring: number[][]): [number, number, number, number] {
  //Convert from parameters
  let ring = arg0_ring

  //Declare local instance variables
  let max_lat = -Infinity
  let max_lon = -Infinity
  let min_lat = Infinity
  let min_lon = Infinity

  //Function body
  for (let i = 0; i < ring.length; i++) {
    let pt = ring[i]
    if (!Array.isArray(pt) || pt.length < 2)
      continue
    if (pt[0] < min_lon)
      min_lon = pt[0]
    if (pt[0] > max_lon)
      max_lon = pt[0]
    if (pt[1] < min_lat)
      min_lat = pt[1]
    if (pt[1] > max_lat)
      max_lat = pt[1]
  }

  //Return statement
  return [min_lon, min_lat, max_lon, max_lat]
}

/**
 * Checks whether a single ring contains `[lon, lat]`.
 *
 * @param {number} arg0_lon
 * @param {number} arg1_lat
 * @param {number[][]} arg2_ring
 *
 * @returns {boolean}
 */
function pointInRing (arg0_lon: number, arg1_lat: number, arg2_ring: number[][]): boolean {
  //Convert from parameters
  let lat = arg1_lat
  let lon = arg0_lon
  let ring = arg2_ring

  //Declare local instance variables
  let inside = false

  //Function body
  for (let i = 0, x = ring.length - 1; i < ring.length; x = i++) {
    let xi = ring[i][0]
    let xj = ring[x][0]
    let yi = ring[i][1]
    let yj = ring[x][1]
    let intersect = ((yi > lat) !== (yj > lat)) &&
      (lon < ((xj - xi)*(lat - yi))/(yj - yi) + xi)
    if (intersect)
      inside = !inside
  }

  //Return statement
  return inside
}

/**
 * Extracts raw polygon rings (`outer`, `holes`, `bbox`) from a Naissance geometry object.
 *
 * @param {any} arg0_geom
 * @param {Array<{ bbox: [number, number, number, number]; holes: number[][][]; outer: number[][] }>} arg1_out
 *
 * @returns {void}
 */
function extractRawPolys (
  arg0_geom: any,
  arg1_out: Array<{ bbox: [number, number, number, number]; holes: number[][][]; outer: number[][] }>
): void {
  //Convert from parameters
  let geom = arg0_geom
  let out = arg1_out

  //Guard clauses
  if (!geom || typeof geom !== 'object')
    return

  //Function body
  let pushPoly = function (arg0_poly: number[][][]): void {
    if (!Array.isArray(arg0_poly) || arg0_poly.length === 0 || !Array.isArray(arg0_poly[0]) || arg0_poly[0].length < 3)
      return
    let bbox = getRingBBox(arg0_poly[0])
    if (bbox[0] <= bbox[2] && bbox[1] <= bbox[3])
      out.push({ bbox, holes: arg0_poly.slice(1), outer: arg0_poly[0] })
  }

  if (geom.type === 'Polygon' && Array.isArray(geom.coordinates)) {
    pushPoly(geom.coordinates)
  } else if (geom.type === 'MultiPolygon' && Array.isArray(geom.coordinates)) {
    for (let i = 0; i < geom.coordinates.length; i++)
      pushPoly(geom.coordinates[i])
  } else if (geom.type === 'Feature' && geom.geometry) {
    extractRawPolys(geom.geometry, out)
  } else if (geom.type === 'FeatureCollection' && Array.isArray(geom.features)) {
    for (let i = 0; i < geom.features.length; i++)
      extractRawPolys(geom.features[i], out)
  } else if (geom.type === 'GeometryCollection' && Array.isArray(geom.geometries)) {
    for (let i = 0; i < geom.geometries.length; i++)
      extractRawPolys(geom.geometries[i], out)
  } else if (geom.geometry) {
    extractRawPolys(geom.geometry, out)
  }
}

/**
 * Streams `data/atlas/atlas_defacto.naissance` once to index keyframe NULL/geometry segments
 * and build a 2°x2° spatial grid of non-occupation sovereign polygons for covered-gap detection.
 *
 * @param {Set<number>} arg0_chunk_ids
 *
 * @returns {NaissanceCoverageIndex}
 */
function loadNaissanceCoverageIndex (arg0_chunk_ids: Set<number>): NaissanceCoverageIndex {
  //Convert from parameters
  let chunk_ids = arg0_chunk_ids

  //Declare local instance variables
  let buf = Buffer.alloc(8*1024*1024)
  let file_path = path.resolve('data/atlas/atlas_defacto.naissance')
  let grid = new Map<string, GridPolyEntry[]>()
  let occupation_ids = new Set<number>()
  let raw_states_path = path.resolve('data/atlas/temp/states.json')
  let state_segs = new Map<number, CoverageSegment[]>()

  //Guard clauses
  if (!fs.existsSync(file_path))
    return { grid, state_segs }

  //Function body
  if (fs.existsSync(raw_states_path)) {
    let raw_states = JSON.parse(fs.readFileSync(raw_states_path, 'utf-8'))
    for (let i = 0; i < raw_states.length; i++) {
      let s = raw_states[i]
      if (s && s.state_id !== undefined && /\(military occupation\)/i.test(String(s.name || '')))
        occupation_ids.add(Number(s.state_id))
    }
  }

  let fd = fs.openSync(file_path, 'r')
  let file_size = fs.statSync(file_path).size
  let leftover = ''
  let pos = 0

  let processLine = function (arg0_raw_line: string): void {
    let line = arg0_raw_line.trim()
    if (!line || line === '{' || line === '}' || line.startsWith('"map_settings":'))
      return
    if (line.endsWith(','))
      line = line.slice(0, -1)
    let colon_idx = line.indexOf('":')
    if (colon_idx === -1)
      return

    let sid = Number(line.slice(1, colon_idx))
    if (!Number.isFinite(sid))
      return

    let ent: any
    try {
      ent = JSON.parse(line.slice(colon_idx + 2))
    } catch {
      return
    }
    if (!ent || ent.class_name !== 'GeometryPolygon')
      return

    let parsed_kfs = parseNaissanceKeyframes(ent)
    if (!parsed_kfs)
      return

    let is_occ = occupation_ids.has(sid)
    let need_segs = chunk_ids.has(sid)
    let segs: CoverageSegment[] = []

    for (let i = 0; i < parsed_kfs.sorted_ts.length; i++) {
      let ts = parsed_kfs.sorted_ts[i]
      let start_frac = UfDate.toFractionalYear(UfDate.convertTimestampToDate(ts))
      let end_frac = (i + 1 < parsed_kfs.sorted_ts.length)
        ? UfDate.toFractionalYear(UfDate.convertTimestampToDate(parsed_kfs.sorted_ts[i + 1]))
        : 2026
      let val = parsed_kfs.kf_map.get(ts)
      let raw_polys: Array<{ bbox: [number, number, number, number]; holes: number[][][]; outer: number[][] }> = []
      if (val && val[0])
        extractRawPolys(val[0], raw_polys)
      let has_geom = raw_polys.length > 0

      if (need_segs)
        segs.push({ end_frac, has_geom, start_frac })

      if (has_geom && !is_occ && (end_frac - start_frac) > 0.1) {
        for (let x = 0; x < raw_polys.length; x++) {
          let rp = raw_polys[x]
          let bb = rp.bbox
          let entry: GridPolyEntry = {
            bbox: bb,
            end_frac,
            holes: rp.holes,
            outer: rp.outer,
            sid,
            start_frac,
          }
          let max_gx = Math.floor(bb[2]/2)
          let max_gy = Math.floor(bb[3]/2)
          let min_gx = Math.floor(bb[0]/2)
          let min_gy = Math.floor(bb[1]/2)

          for (let gx = min_gx; gx <= max_gx; gx++) {
            for (let gy = min_gy; gy <= max_gy; gy++) {
              let ck = `${gx}_${gy}`
              let bucket = grid.get(ck)
              if (!bucket) {
                bucket = []
                grid.set(ck, bucket)
              }
              bucket.push(entry)
            }
          }
        }
      }
    }

    if (need_segs && segs.length > 0)
      state_segs.set(sid, segs)
  }

  for (; pos < file_size;) {
    let bytes_to_read = Math.min(buf.length, file_size - pos)
    let bytes_read = fs.readSync(fd, buf, 0, bytes_to_read, pos)
    pos += bytes_read

    let chunk = leftover + buf.toString('utf-8', 0, bytes_read)
    let last_nl = chunk.lastIndexOf('\n')
    if (last_nl === -1) {
      leftover = chunk
      continue
    }
    let lines = chunk.slice(0, last_nl).split('\n')
    leftover = chunk.slice(last_nl + 1)
    for (let i = 0; i < lines.length; i++)
      processLine(lines[i])
  }
  if (leftover.trim().length > 0)
    processLine(leftover)

  fs.closeSync(fd)

  //Return statement
  return { grid, state_segs }
}

/**
 * Checks whether `[lon, lat]` at `year_frac` is covered by any non-occupation polity other than `exclude_sid`
 * (either inside its polygon or within a 0,08-deg coastal/vertex tolerance).
 *
 * @param {number} arg0_exclude_sid
 * @param {number} arg1_lon
 * @param {number} arg2_lat
 * @param {number} arg3_year_frac
 * @param {Map<string, GridPolyEntry[]>} arg4_grid
 *
 * @returns {boolean}
 */
function isPointCoveredByOtherPolity (
  arg0_exclude_sid: number,
  arg1_lon: number,
  arg2_lat: number,
  arg3_year_frac: number,
  arg4_grid: Map<string, GridPolyEntry[]>
): boolean {
  //Convert from parameters
  let exclude_sid = arg0_exclude_sid
  let grid = arg4_grid
  let lat = arg2_lat
  let lon = arg1_lon
  let year_frac = arg3_year_frac

  //Declare local instance variables
  let max_gx = Math.floor((lon + 0.08)/2)
  let max_gy = Math.floor((lat + 0.08)/2)
  let min_gx = Math.floor((lon - 0.08)/2)
  let min_gy = Math.floor((lat - 0.08)/2)
  let tol = 0.08

  //Function body
  for (let gx = min_gx; gx <= max_gx; gx++) {
    for (let gy = min_gy; gy <= max_gy; gy++) {
      let bucket = grid.get(`${gx}_${gy}`)
      if (!bucket)
        continue
      for (let i = 0; i < bucket.length; i++) {
        let p = bucket[i]
        if (p.sid === exclude_sid)
          continue
        if (year_frac < p.start_frac || year_frac >= p.end_frac)
          continue
        let bb = p.bbox
        if (lon < bb[0] - tol || lon > bb[2] + tol || lat < bb[1] - tol || lat > bb[3] + tol)
          continue

        if (lon >= bb[0] && lon <= bb[2] && lat >= bb[1] && lat <= bb[3] && pointInRing(lon, lat, p.outer)) {
          let in_hole = false
          for (let x = 0; x < p.holes.length; x++) {
            if (pointInRing(lon, lat, p.holes[x])) {
              in_hole = true
              break
            }
          }
          if (!in_hole)
            return true
        }

        for (let x = 0; x < p.outer.length; x++) {
          if (Math.hypot(p.outer[x][0] - lon, p.outer[x][1] - lat) <= tol)
            return true
        }
      }
    }
  }

  //Return statement
  return false
}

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
 * with exact Stadestér 2.0 keys, `[lng, lat]` coordinates, and Rule C covered NULL-gap masking.
 *
 * @returns {void}
 */
function rebuildStateCapitals (): void {
  //Declare local instance variables
  let chunks = loadCapitalChunks(path.resolve('tests/capitals/chunks'))
  let coords_map = loadStadesterCoordsMap()
  let coverage_idx: NaissanceCoverageIndex
  let ghost_years_masked = 0
  let out_path = path.resolve('data/stadester/state_capitals.json')
  let sorted_ids = Array.from(chunks.keys()).sort((arg0_a, arg1_b) => arg0_a - arg1_b)
  let state_capitals: Record<string, any> = {}
  let states_clipped = 0
  let tmp_path = `${out_path}.tmp.${process.pid}.${Date.now()}`
  let total_timeline = 0

  //Guard clauses
  assert.strictEqual(sorted_ids.length, 7835, `Expected 7835 states from chunks, found ${sorted_ids.length}`)

  //Function body
  coverage_idx = loadNaissanceCoverageIndex(new Set(sorted_ids))

  for (let i = 0; i < sorted_ids.length; i++) {
    let id = sorted_ids[i]
    let entry = chunks.get(id)!
    if (entry.status === 'ACAPITAL' || !entry.timeline || entry.timeline.length === 0) {
      state_capitals[String(id)] = {
        acapital: true,
        fill: entry.fill,
      }
      continue
    }

    let built_timeline: any[] = []
    let segs = coverage_idx.state_segs.get(id)
    let state_was_clipped = false

    for (let x = 0; x < entry.timeline.length; x++) {
      let item = entry.timeline[x]
      let key = item.key || ''
      let coords = coords_map.get(key)
      assert(key && coords, `Missing Stadestér 2.0 key/coords for state ${id} city '${item.city}' (${key})`)
      assert(Number.isFinite(coords[0]) && Number.isFinite(coords[1]), `Invalid coords for state ${id} key '${key}'`)

      let covered_nulls: Array<{ end: number; start: number }> = []
      if (segs && segs.length > 0) {
        for (let y = 0; y < segs.length; y++) {
          let s = segs[y]
          if (s.has_geom)
            continue
          let ovl_start = Math.max(s.start_frac, item.start_frac)
          let ovl_end = Math.min(s.end_frac, item.stop_frac)
          if (ovl_end - ovl_start >= 2.0) {
            let mid_frac = (ovl_start + ovl_end)*0.5
            if (isPointCoveredByOtherPolity(id, coords[0], coords[1], mid_frac, coverage_idx.grid)) {
              covered_nulls.push({ end: ovl_end, start: ovl_start })
              ghost_years_masked += (ovl_end - ovl_start)
            }
          }
        }
      }

      if (covered_nulls.length === 0) {
        total_timeline++
        built_timeline.push({
          city: item.city,
          coords: [coords[0], coords[1]],
          key,
          start: item.start,
          start_frac: item.start_frac,
          stop: item.stop,
          stop_frac: item.stop_frac,
        })
        continue
      }

      state_was_clipped = true
      covered_nulls.sort((arg0_a, arg1_b) => arg0_a.start - arg1_b.start)

      let cursor_frac = item.start_frac
      let cursor_str = item.start
      let clipped_tail_cut = false

      for (let y = 0; y < covered_nulls.length; y++) {
        let gap = covered_nulls[y]
        if (gap.start > cursor_frac + 0.05) {
          total_timeline++
          built_timeline.push({
            city: item.city,
            coords: [coords[0], coords[1]],
            key,
            start: cursor_str,
            start_frac: cursor_frac,
            stop: formatFracToDateString(gap.start),
            stop_frac: gap.start,
          })
        }
        if (gap.end > cursor_frac) {
          cursor_frac = gap.end
          cursor_str = formatFracToDateString(gap.end)
          if (gap.end >= item.stop_frac - 0.05)
            clipped_tail_cut = true
        }
      }

      if (!clipped_tail_cut && item.stop_frac > cursor_frac + 0.05) {
        total_timeline++
        built_timeline.push({
          city: item.city,
          coords: [coords[0], coords[1]],
          key,
          start: cursor_str,
          start_frac: cursor_frac,
          stop: item.stop,
          stop_frac: item.stop_frac,
        })
      }
    }

    if (state_was_clipped)
      states_clipped++

    if (built_timeline.length === 0) {
      state_capitals[String(id)] = {
        acapital: true,
        fill: entry.fill,
      }
    } else {
      state_capitals[String(id)] = {
        acapital: false,
        fill: entry.fill,
        timeline: built_timeline,
      }
    }
  }

  fs.writeFileSync(tmp_path, JSON.stringify(state_capitals, null, 2) + '\n', 'utf-8')
  fs.renameSync(tmp_path, out_path)
  console.log(`[rebuildStateCapitals] Rule C masked ${Math.round(ghost_years_masked)} ghost capital-years across ${states_clipped} states.`)
  console.log(`[rebuildStateCapitals] Wrote ${Object.keys(state_capitals).length} states (${total_timeline} timeline entries with 100% key+coords) to ${out_path}`)
}

rebuildStateCapitals()
