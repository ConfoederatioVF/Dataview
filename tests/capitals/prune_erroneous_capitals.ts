import * as fs from 'fs'
import * as path from 'path'
import { parseYearMonthDay } from '../../core/framework/stadester/city_metadata_framework.ts'
import { UfDate } from '../../core/framework/utils/uf_date.ts'
import { parseNaissanceKeyframes } from '../../core/server/atlas_naissance_loader.ts'
import { readPackedString } from '../../core/server/stadester_binary_format.ts'
import { loadBinaryStore } from '../../core/server/stadester_compiler.ts'

interface PolyEntry {
  area_km2: number
  bbox: [number, number, number, number]
  holes: number[][][]
  outer: number[][]
}

interface StateSegment {
  area_km2: number
  dur: number
  end_frac: number
  has_geom: boolean
  polys: PolyEntry[]
  start_frac: number
}

interface TimelineRow {
  city: string
  indent: string
  key: string
  start: string
  start_frac: number
  stop: string
  stop_frac: number
}

interface PolityLifetimeOverride {
  acapital?: boolean
  max_stop?: string
  min_start?: string
  reason?: string
}

let CURATED_POLITY_LIFETIME_OVERRIDES: Record<number, PolityLifetimeOverride> = {
  253: { max_stop: '-221.1.1' },
  312: { max_stop: '-722.1.1' },
  577: { max_stop: '-655.1.1' },
  581: { max_stop: '-611.1.1' },
  640: { max_stop: '-546.1.1' },
  952: { max_stop: '321.1.1' },
  1345: { max_stop: '1279.1.1' },
  1374: { max_stop: '-294.1.1' },
  1378: { max_stop: '-287.1.1' },
  1385: { max_stop: '-63.1.1' },
  1500: { max_stop: '-88.1.1' },
  1507: { max_stop: '-20.1.1' },
  1537: { max_stop: '-37.1.1' },
  1679: { max_stop: '626.1.1' },
  1709: { max_stop: '1365.1.1' },
  1847: { max_stop: '582.1.1' },
  1919: { max_stop: '1098.1.1' },
  1971: { max_stop: '1510.11.25', min_start: '1490.1.1' },
  2003: { max_stop: '1065.1.1' },
  2017: { max_stop: '920.1.1' },
  2044: { max_stop: '816.1.1' },
  2074: { max_stop: '1513.1.1' },
  2176: { max_stop: '1004.1.1' },
  2295: { max_stop: '1803.2.25' },
  2313: { max_stop: '1190.1.1' },
  2481: { max_stop: '1490.1.1' },
  2703: { max_stop: '1322.1.1' },
  2896: { max_stop: '1736.3.28' },
  2906: { max_stop: '1146.1.1' },
  3291: { max_stop: '1247.1.1' },
  3487: { max_stop: '1387.10.18' },
  3721: { max_stop: '1797.1.1' },
  3776: { max_stop: '1443.11.22' },
  3930: { max_stop: '1893.4.29' },
  4164: { max_stop: '1642.1.9' },
  4311: {
    acapital: true,
    reason: 'Uninhabited Portuguese oceanic claim; French Réunion and Dutch/British Mauritius are separate polities',
  },
  4358: { max_stop: '1686.9.12' },
  4363: { max_stop: '1671.1.28' },
  4391: { max_stop: '1556.1.1' },
  4402: { max_stop: '1698.12.13' },
  4411: { max_stop: '1708.7.5' },
  4835: { max_stop: '1796.2.15' },
  4950: { max_stop: '1840.1.1' },
  4960: { max_stop: '1712.1.24' },
}

/**
 * Computes polygon ring shoelace area in squared degrees.
 *
 * @param {number[][]} arg0_ring
 *
 * @returns {number}
 */
function computeRingAreaDeg2 (arg0_ring: number[][]): number {
  //Convert from parameters
  let ring = arg0_ring

  //Declare local instance variables
  let area_acc = 0

  //Function body
  for (let i = 0, x = ring.length - 1; i < ring.length; x = i++)
    area_acc += ring[x][0]*ring[i][1] - ring[i][0]*ring[x][1]

  //Return statement
  return Math.abs(area_acc)*0.5
}

/**
 * Extracts polygon rings with bboxes and approximate area (km2) from raw Naissance geometry objects.
 *
 * @param {any} arg0_geom
 * @param {PolyEntry[]} arg1_out
 *
 * @returns {void}
 */
function extractPolysFromGeometry (arg0_geom: any, arg1_out: PolyEntry[]): void {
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
    let lat_sum = 0
    let max_lat = -Infinity
    let max_lon = -Infinity
    let min_lat = Infinity
    let min_lon = Infinity
    let outer = arg0_poly[0]

    for (let i = 0; i < outer.length; i++) {
      let pt = outer[i]
      if (!Array.isArray(pt) || pt.length < 2)
        continue
      lat_sum += pt[1]
      if (pt[0] < min_lon)
        min_lon = pt[0]
      if (pt[0] > max_lon)
        max_lon = pt[0]
      if (pt[1] < min_lat)
        min_lat = pt[1]
      if (pt[1] > max_lat)
        max_lat = pt[1]
    }
    if (min_lon > max_lon || min_lat > max_lat)
      return

    let area_deg2 = computeRingAreaDeg2(outer)
    let cos_lat = Math.max(0.05, Math.cos((lat_sum/outer.length)*Math.PI/180))
    for (let i = 1; i < arg0_poly.length; i++) {
      if (Array.isArray(arg0_poly[i]) && arg0_poly[i].length >= 3)
        area_deg2 -= computeRingAreaDeg2(arg0_poly[i])
    }

    out.push({
      area_km2: Math.max(0, area_deg2)*12321*cos_lat,
      bbox: [min_lon, min_lat, max_lon, max_lat],
      holes: arg0_poly.slice(1),
      outer,
    })
  }

  if (geom.type === 'Polygon' && Array.isArray(geom.coordinates)) {
    pushPoly(geom.coordinates)
  } else if (geom.type === 'MultiPolygon' && Array.isArray(geom.coordinates)) {
    for (let i = 0; i < geom.coordinates.length; i++)
      pushPoly(geom.coordinates[i])
  } else if (geom.type === 'Feature' && geom.geometry) {
    extractPolysFromGeometry(geom.geometry, out)
  } else if (geom.type === 'FeatureCollection' && Array.isArray(geom.features)) {
    for (let i = 0; i < geom.features.length; i++)
      extractPolysFromGeometry(geom.features[i], out)
  } else if (geom.type === 'GeometryCollection' && Array.isArray(geom.geometries)) {
    for (let i = 0; i < geom.geometries.length; i++)
      extractPolysFromGeometry(geom.geometries[i], out)
  } else if (geom.geometry) {
    extractPolysFromGeometry(geom.geometry, out)
  }
}

/**
 * Formats a fractional year into `YYYY.M.D` string compatible with chunk timelines.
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
 * Evaluates whether `[lon, lat]` lies inside `polys` and otherwise returns minimum outer-vertex distance.
 *
 * @param {number} arg0_lon
 * @param {number} arg1_lat
 * @param {PolyEntry[]} arg2_polys
 *
 * @returns {{ dist: number; inside: boolean }}
 */
function evaluatePointInPolys (
  arg0_lon: number,
  arg1_lat: number,
  arg2_polys: PolyEntry[]
): { dist: number; inside: boolean } {
  //Convert from parameters
  let lat = arg1_lat
  let lon = arg0_lon
  let polys = arg2_polys

  //Declare local instance variables
  let min_d = Infinity

  //Function body
  for (let i = 0; i < polys.length; i++) {
    let p = polys[i]
    let rb = p.bbox
    if (lon >= rb[0] && lon <= rb[2] && lat >= rb[1] && lat <= rb[3]) {
      if (pointInRing(lon, lat, p.outer)) {
        let in_hole = false
        for (let x = 0; x < p.holes.length; x++) {
          if (pointInRing(lon, lat, p.holes[x])) {
            in_hole = true
            break
          }
        }
        if (!in_hole)
          return { dist: 0, inside: true }
      }
    }
    let dx = lon < rb[0] ? (rb[0] - lon) : (lon > rb[2] ? (lon - rb[2]) : 0)
    let dy = lat < rb[1] ? (rb[1] - lat) : (lat > rb[3] ? (lat - rb[3]) : 0)
    if (Math.hypot(dx, dy) < min_d) {
      for (let x = 0; x < p.outer.length; x++) {
        let d = Math.hypot(p.outer[x][0] - lon, p.outer[x][1] - lat)
        if (d < min_d)
          min_d = d
      }
    }
  }

  //Return statement
  return { dist: min_d, inside: false }
}

/**
 * Loads `[lon, lat]` coordinates for all Stadestér 2.0 keys from `hot_index.bin` and `city_metadata/*.json`.
 *
 * @returns {Map<string, [number, number]>}
 */
function loadSettlementCoordsMap (): Map<string, [number, number]> {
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
      coords_map.set(key, [Number(store.lon[i]), Number(store.lat[i])])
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
 * Streams `data/atlas/atlas_defacto.naissance` once and builds timeline geometry segments for requested state IDs.
 *
 * @param {Set<number>} arg0_needed_ids
 *
 * @returns {Map<number, StateSegment[]>}
 */
function loadNaissanceSegments (arg0_needed_ids: Set<number>): Map<number, StateSegment[]> {
  //Convert from parameters
  let needed_ids = arg0_needed_ids

  //Declare local instance variables
  let buf = Buffer.alloc(8*1024*1024)
  let file_path = path.resolve('data/atlas/atlas_defacto.naissance')
  let result = new Map<number, StateSegment[]>()

  //Guard clauses
  if (!fs.existsSync(file_path))
    return result

  //Function body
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
    if (!needed_ids.has(sid))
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

    let segs: StateSegment[] = []
    for (let i = 0; i < parsed_kfs.sorted_ts.length; i++) {
      let ts = parsed_kfs.sorted_ts[i]
      let start_frac = UfDate.toFractionalYear(UfDate.convertTimestampToDate(ts))
      let end_frac = (i + 1 < parsed_kfs.sorted_ts.length)
        ? UfDate.toFractionalYear(UfDate.convertTimestampToDate(parsed_kfs.sorted_ts[i + 1]))
        : 2026
      let val = parsed_kfs.kf_map.get(ts)
      let polys: PolyEntry[] = []
      if (val && val[0])
        extractPolysFromGeometry(val[0], polys)
      let area_km2 = 0
      for (let x = 0; x < polys.length; x++)
        area_km2 += polys[x].area_km2
      segs.push({
        area_km2,
        dur: end_frac - start_frac,
        end_frac,
        has_geom: polys.length > 0 && area_km2 > 0,
        polys,
        start_frac,
      })
    }

    if (segs.length > 0)
      result.set(sid, segs)
  }

  while (pos < file_size) {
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
  return result
}

/**
 * Clamps parsed timeline rows against optional `min_start` and `max_stop` boundaries without introducing no-op diffs.
 *
 * @param {TimelineRow[]} arg0_rows
 * @param {string | undefined} arg1_min_start
 * @param {string | undefined} arg2_max_stop
 *
 * @returns {{ changed: boolean; rows: TimelineRow[] }}
 */
function clampTimelineRows (
  arg0_rows: TimelineRow[],
  arg1_min_start: string | undefined,
  arg2_max_stop: string | undefined
): { changed: boolean; rows: TimelineRow[] } {
  //Convert from parameters
  let max_stop = arg2_max_stop
  let min_start = arg1_min_start
  let rows = arg0_rows

  //Declare local instance variables
  let changed = false
  let max_stop_frac = max_stop ? parseYearMonthDay(max_stop).year_frac : Infinity
  let min_start_frac = min_start ? parseYearMonthDay(min_start).year_frac : -Infinity
  let out_rows: TimelineRow[] = []

  //Guard clauses
  if (rows.length === 0 || (!min_start && !max_stop))
    return { changed: false, rows }

  //Function body
  for (let i = 0; i < rows.length; i++) {
    let r = { ...rows[i] }
    if (max_stop && r.start_frac >= max_stop_frac - 0.02) {
      if (out_rows.length > 0) {
        changed = true
        continue
      }
      break
    }
    if (min_start && r.stop_frac <= min_start_frac + 0.02) {
      if (i + 1 < rows.length) {
        changed = true
        continue
      }
    }
    if (min_start && r.start_frac < min_start_frac - 0.02) {
      r.start = min_start
      r.start_frac = min_start_frac
      changed = true
    }
    if (max_stop && r.stop_frac > max_stop_frac + 0.02) {
      r.stop = max_stop
      r.stop_frac = max_stop_frac
      changed = true
    }
    out_rows.push(r)
  }

  //Return statement
  return { changed, rows: out_rows.length > 0 ? out_rows : rows }
}

/**
 * Applies curated lifetime overrides plus automated glitch-spike (Rule A) and zombie-sliver (Rule B) pruning
 * across all 12 capital chunk files and `acapital_states.json`.
 *
 * @returns {void}
 */
function main (): void {
  //Declare local instance variables
  let acap_path = path.resolve('tests/capitals/chunks/acapital_states.json')
  let acap_list: Array<{ name: string; reason: string; state_id: number }> = JSON.parse(fs.readFileSync(acap_path, 'utf-8'))
  let acap_changed = false
  let chunk_dir = path.resolve('tests/capitals/chunks')
  let chunk_files = fs.readdirSync(chunk_dir).filter((arg0_f) => /^chunk_\d+\.txt$/i.test(arg0_f)).sort()
  let coords_map = loadSettlementCoordsMap()
  let dry_run = process.argv.includes('--dry-run')
  let hdr_pat = /^STATE:\s*\[(\d+)\]\s*(.*?)\s*\([^)]+\)\s*\[fill:\s*(#[0-9A-Fa-f]+)\]\s*$/
  let needed_ids = new Set<number>()
  let rule_a_count = 0
  let rule_b_count = 0
  let segs_by_id: Map<number, StateSegment[]>
  let tl_pat = /^(\s*)(-?\d+\.\d+\.\d+)\s*->\s*(-?\d+\.\d+\.\d+):\s*(.+?)(?:\s+\[(.+)\])?\s*$/
  let total_states_updated = 0

  //Function body
  for (let i = 0; i < chunk_files.length; i++) {
    let lines = fs.readFileSync(path.join(chunk_dir, chunk_files[i]), 'utf-8').split(/\r?\n/)
    for (let x = 0; x < lines.length; x++) {
      let hm = hdr_pat.exec(lines[x])
      if (hm)
        needed_ids.add(Number(hm[1]))
    }
  }

  segs_by_id = loadNaissanceSegments(needed_ids)

  for (let f_i = 0; f_i < chunk_files.length; f_i++) {
    let file_name = chunk_files[f_i]
    let file_path = path.join(chunk_dir, file_name)
    let raw = fs.readFileSync(file_path, 'utf-8')
    let eol = raw.includes('\r\n') ? '\r\n' : '\n'
    let lines = raw.split(/\r?\n/)
    let file_changed = false
    let new_lines: string[] = []

    for (let i = 0; i < lines.length; i++) {
      let line = lines[i]
      let hm = hdr_pat.exec(line)
      if (!hm) {
        new_lines.push(line)
        continue
      }

      let sid = Number(hm[1])
      let sname = hm[2]
      let block_end = i + 1
      for (; block_end < lines.length && !lines[block_end].startsWith('---'); block_end++)
        continue

      let status = 'CAPITAL'
      let tl_rows: TimelineRow[] = []
      for (let x = i + 1; x < block_end; x++) {
        let trimmed = lines[x].trim()
        if (trimmed.startsWith('STATUS:')) {
          status = trimmed.slice('STATUS:'.length).trim() === 'ACAPITAL' ? 'ACAPITAL' : 'CAPITAL'
        } else if (status === 'CAPITAL' && trimmed.includes('->')) {
          let tm = tl_pat.exec(lines[x])
          if (tm) {
            tl_rows.push({
              city: tm[4].trim(),
              indent: tm[1],
              key: (tm[5] || '').trim(),
              start: tm[2],
              start_frac: parseYearMonthDay(tm[2]).year_frac,
              stop: tm[3],
              stop_frac: parseYearMonthDay(tm[3]).year_frac,
            })
          }
        }
      }

      let override = CURATED_POLITY_LIFETIME_OVERRIDES[sid]
      if (override && override.acapital) {
        let reason_str = override.reason || 'Acapital polity'
        if (status !== 'ACAPITAL') {
          new_lines.push(line)
          new_lines.push('STATUS: ACAPITAL')
          new_lines.push(`REASON: ${reason_str}`)
          file_changed = true
          total_states_updated++
          console.log(`[prune_erroneous_capitals] ACAPITAL [${sid}] ${sname}: ${reason_str}`)
        } else {
          for (let x = i; x < block_end; x++)
            new_lines.push(lines[x])
        }
        let existing_acap = acap_list.find((arg0_item) => Number(arg0_item.state_id) === sid)
        if (!existing_acap) {
          acap_list.push({ name: sname, reason: reason_str, state_id: sid })
          acap_changed = true
        }
        i = block_end - 1
        continue
      }

      if (status !== 'CAPITAL' || tl_rows.length === 0) {
        for (let x = i; x < block_end; x++)
          new_lines.push(lines[x])
        i = block_end - 1
        continue
      }

      let min_start_str = override?.min_start
      let max_stop_str = override?.max_stop
      let max_stop_frac = max_stop_str ? parseYearMonthDay(max_stop_str).year_frac : Infinity
      let segs = segs_by_id.get(sid) || []

      if (segs.length > 0) {
        let real_segs = segs.filter((arg0_s) => arg0_s.has_geom && arg0_s.dur > 0.1)
        let has_trailing_spike = false
        for (let x = 0; x < segs.length; x++) {
          let s = segs[x]
          let prev_null = x === 0 || !segs[x - 1].has_geom
          let next_null = x + 1 >= segs.length || !segs[x + 1].has_geom
          if (s.has_geom && s.dur <= 0.1 && prev_null && next_null) {
            if (real_segs.length > 0 && s.start_frac >= real_segs[real_segs.length - 1].end_frac - 0.01) {
              has_trailing_spike = true
              break
            }
          }
        }

        //Rule A: Trim ancient/historical states stretched across centuries by trailing glitch spikes (<=0.1yr)
        let last_tl = tl_rows[tl_rows.length - 1]
        if (has_trailing_spike && real_segs.length > 0) {
          let real_end = real_segs[real_segs.length - 1].end_frac
          if (real_end < 1800 && last_tl.stop_frac - real_end >= 10 && real_end < max_stop_frac - 0.05) {
            max_stop_frac = real_end
            max_stop_str = formatFracToDateString(real_end)
            rule_a_count++
          }
        }

        //Rule B: Trim zombie coastal/vector sliver tails where area collapses and capital is outside polygon
        if (real_segs.length >= 2) {
          let peak_area = 0
          for (let x = 0; x < real_segs.length; x++) {
            if (real_segs[x].area_km2 > peak_area)
              peak_area = real_segs[x].area_km2
          }
          let cur_tl = tl_rows[tl_rows.length - 1]
          let cap_coords = cur_tl.key ? coords_map.get(cur_tl.key) : undefined
          if (cap_coords && peak_area >= 40) {
            let ovl = real_segs.filter((arg0_s) => arg0_s.end_frac > cur_tl.start_frac && arg0_s.start_frac < cur_tl.stop_frac)
            if (ovl.length >= 2) {
              let isZombieSliver = function (arg0_seg: StateSegment): boolean {
                let ev = evaluatePointInPolys(cap_coords![0], cap_coords![1], arg0_seg.polys)
                if (ev.inside)
                  return false
                if (arg0_seg.area_km2 < Math.min(25, peak_area*0.25) && ev.dist >= 0.04)
                  return true
                if (arg0_seg.area_km2 < Math.min(250, peak_area*0.05) && ev.dist >= 0.50)
                  return true
                return false
              }
              let last_ovl = ovl[ovl.length - 1]
              if (isZombieSliver(last_ovl)) {
                let tail_start = last_ovl.start_frac
                for (let x = ovl.length - 1; x >= 0; x--) {
                  if (isZombieSliver(ovl[x]))
                    tail_start = ovl[x].start_frac
                  else
                    break
                }
                let tail_end = Math.min(last_ovl.end_frac, cur_tl.stop_frac)
                if (tail_end - tail_start >= 10 && tail_start < max_stop_frac - 0.05) {
                  max_stop_frac = tail_start
                  max_stop_str = formatFracToDateString(tail_start)
                  rule_b_count++
                }
              }
            }
          }
        }
      }

      let clamped = clampTimelineRows(tl_rows, min_start_str, max_stop_str)
      if (!clamped.changed) {
        for (let x = i; x < block_end; x++)
          new_lines.push(lines[x])
      } else {
        new_lines.push(line)
        new_lines.push('STATUS: CAPITAL')
        new_lines.push('TIMELINE:')
        for (let x = 0; x < clamped.rows.length; x++) {
          let r = clamped.rows[x]
          let key_suf = r.key ? ` [${r.key}]` : ''
          new_lines.push(`${r.indent}${r.start} -> ${r.stop}: ${r.city}${key_suf}`)
        }
        file_changed = true
        total_states_updated++
        let old_last = tl_rows[tl_rows.length - 1]
        let new_last = clamped.rows[clamped.rows.length - 1]
        console.log(`[prune_erroneous_capitals] TRIM [${sid}] ${sname}: ${tl_rows[0].start}..${old_last.stop} -> ${clamped.rows[0].start}..${new_last.stop}`)
      }

      i = block_end - 1
    }

    if (!dry_run && file_changed)
      fs.writeFileSync(file_path, new_lines.join(eol), 'utf-8')
  }

  if (!dry_run && acap_changed) {
    acap_list.sort((arg0_a, arg1_b) => Number(arg0_a.state_id) - Number(arg1_b.state_id))
    fs.writeFileSync(acap_path, JSON.stringify(acap_list, null, 2) + '\n', 'utf-8')
  }

  console.log(`[prune_erroneous_capitals] Done (dry_run=${dry_run}): states_updated=${total_states_updated}, rule_a_triggered=${rule_a_count}, rule_b_triggered=${rule_b_count}`)
}

main()
