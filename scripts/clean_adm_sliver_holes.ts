import fs from 'fs'
import path from 'path'
import readline from 'readline'
import { FilepathDefines } from '../core/server/filepath_defines.ts'

let KM_PER_DEG_LAT = 111.32

export interface RingMetricSummary {
  area_km2: number
  bbox: [number, number, number, number]
  compactness: number
  eff_width_m: number
  mean_lat: number
  mean_lon: number
  perim_km: number
  verts: number
}

interface IndexedOuterRing {
  area_km2: number
  bbox: [number, number, number, number]
  end_ts: number
  entity_id: string
  start_ts: number
}

interface KeyframeInterval {
  end_ts: number
  geom: any
  name: string
  start_ts: number
  ts_key: string
}

export interface SliverCleanupReport {
  bytes_after: number
  bytes_before: number
  enclave_protected_holes: number
  entities_modified: number
  entities_scanned: number
  file: string
  holes_closed: number
  holes_kept_geometric: number
  holes_total_before: number
  indexed_outer_rings: number
  keyframes_modified: number
  spotlight: Record<string, { closed: number; enclave_protected: number; kept_geometric: number }>
}

/**
 * Computes Intersection-over-Union of two [minX, minY, maxX, maxY] bounding boxes.
 *
 * @param {[number, number, number, number]} arg0_a
 * @param {[number, number, number, number]} arg1_b
 *
 * @returns {number}
 */
function computeBBoxIoU (
  arg0_a: [number, number, number, number],
  arg1_b: [number, number, number, number]
): number {
  //Convert from parameters
  let box_a = arg0_a
  let box_b = arg1_b

  //Declare local instance variables
  let area_a: number
  let area_b: number
  let inter: number
  let ix0 = Math.max(box_a[0], box_b[0])
  let ix1 = Math.min(box_a[2], box_b[2])
  let iy0 = Math.max(box_a[1], box_b[1])
  let iy1 = Math.min(box_a[3], box_b[3])

  //Guard clauses
  if (ix1 <= ix0 || iy1 <= iy0)
    return 0

  //Function body
  inter = (ix1 - ix0)*(iy1 - iy0)
  area_a = Math.max(1e-12, (box_a[2] - box_a[0])*(box_a[3] - box_a[1]))
  area_b = Math.max(1e-12, (box_b[2] - box_b[0])*(box_b[3] - box_b[1]))

  //Return statement
  return inter/(area_a + area_b - inter)
}

/**
 * Computes local equirectangular metric properties for a polygon ring:
 * area (km2), perimeter (km), Polsby-Popper compactness (4*pi*A / P^2),
 * effective thickness (2*A / P in metres), unique vertex count, and bounding box.
 *
 * @param {any[]} arg0_ring
 *
 * @returns {RingMetricSummary}
 */
export function computeRingMetrics (arg0_ring: any[]): RingMetricSummary {
  //Convert from parameters
  let ring = arg0_ring

  //Guard clauses
  if (!Array.isArray(ring) || ring.length < 3) {
    return {
      area_km2: 0,
      bbox: [0, 0, 0, 0],
      compactness: 0,
      eff_width_m: 0,
      mean_lat: 0,
      mean_lon: 0,
      perim_km: 0,
      verts: 0,
    }
  }

  //Declare local instance variables
  let area2 = 0
  let area_km2: number
  let compactness: number
  let cos_lat: number
  let eff_width_m: number
  let is_closed = Boolean(
    ring[0] &&
    ring[ring.length - 1] &&
    ring[0][0] === ring[ring.length - 1][0] &&
    ring[0][1] === ring[ring.length - 1][1]
  )
  let kx: number
  let lat_sum = 0
  let lon_sum = 0
  let max_x = -Infinity
  let max_y = -Infinity
  let mean_lat: number
  let mean_lon: number
  let min_x = Infinity
  let min_y = Infinity
  let perim_km = 0
  let v_count = is_closed ? ring.length - 1 : ring.length

  //Guard clauses
  if (v_count < 3) {
    return {
      area_km2: 0,
      bbox: [0, 0, 0, 0],
      compactness: 0,
      eff_width_m: 0,
      mean_lat: 0,
      mean_lon: 0,
      perim_km: 0,
      verts: v_count,
    }
  }

  //Function body
  for (let i = 0; i < v_count; i++) {
    let pt = ring[i]
    let x = Number(pt[0])
    let y = Number(pt[1])
    if (x < min_x) min_x = x
    if (x > max_x) max_x = x
    if (y < min_y) min_y = y
    if (y > max_y) max_y = y
    lon_sum += x
    lat_sum += y
  }

  mean_lat = lat_sum/v_count
  mean_lon = lon_sum/v_count
  cos_lat = Math.max(0.01, Math.cos(mean_lat*Math.PI/180))
  kx = KM_PER_DEG_LAT*cos_lat

  for (let i = 0; i < v_count; i++) {
    let j = (i + 1) % v_count
    let x1 = (Number(ring[i][0]) - mean_lon)*kx
    let y1 = (Number(ring[i][1]) - mean_lat)*KM_PER_DEG_LAT
    let x2 = (Number(ring[j][0]) - mean_lon)*kx
    let y2 = (Number(ring[j][1]) - mean_lat)*KM_PER_DEG_LAT
    area2 += x1*y2 - x2*y1
    perim_km += Math.hypot(x2 - x1, y2 - y1)
  }

  area_km2 = Math.abs(area2)*0.5
  compactness = perim_km > 0 ? (4*Math.PI*area_km2)/(perim_km*perim_km) : 0
  eff_width_m = perim_km > 0 ? ((2*area_km2)/perim_km)*1000 : 0

  //Return statement
  return {
    area_km2,
    bbox: [min_x, min_y, max_x, max_y],
    compactness,
    eff_width_m,
    mean_lat,
    mean_lon,
    perim_km,
    verts: v_count,
  }
}

/**
 * Extracts geometry keyframe intervals with their active [start_ts, end_ts) span from an entity history object.
 *
 * @param {Record<string, any>} arg0_history
 *
 * @returns {KeyframeInterval[]}
 */
function extractGeometryIntervals (arg0_history: Record<string, any>): KeyframeInterval[] {
  //Convert from parameters
  let history = arg0_history || {}

  //Declare local instance variables
  let intervals: KeyframeInterval[] = []
  let prev_name = ''
  let ts_keys = Object.keys(history)
    .map(Number)
    .filter(Number.isFinite)
    .sort((arg0_a, arg1_b) => arg0_a - arg1_b)

  //Function body
  for (let i = 0; i < ts_keys.length; i++) {
    let ts = ts_keys[i]
    let ts_key = String(ts)
    let entry = history[ts_key]
    if (!Array.isArray(entry))
      continue
    if (entry[2]?.name)
      prev_name = String(entry[2].name)
    let geom = entry[0]
    let end_ts = (i + 1 < ts_keys.length) ? ts_keys[i + 1] : 999999999999
    if (geom && typeof geom === 'object' && geom.coordinates) {
      intervals.push({
        end_ts,
        geom,
        name: prev_name,
        start_ts: ts,
        ts_key,
      })
    }
  }

  //Return statement
  return intervals
}

/**
 * Determines whether an interior polygon ring is a geometric union/simplification sliver hole
 * using area, vertex count, effective thickness (2A/P), Polsby-Popper compactness, and outer-ring area share.
 *
 * @param {RingMetricSummary} arg0_hole
 * @param {number} arg1_outer_area_km2
 *
 * @returns {boolean}
 */
export function isGeometricSliverHole (
  arg0_hole: RingMetricSummary,
  arg1_outer_area_km2: number
): boolean {
  //Convert from parameters
  let hole = arg0_hole
  let outer_area_km2 = arg1_outer_area_km2

  //Declare local instance variables
  let area_ratio = hole.area_km2/Math.max(1e-9, outer_area_km2)

  //Guard clauses
  if (hole.verts < 3 || hole.area_km2 < 1e-4 || hole.eff_width_m < 10)
    return true

  if (area_ratio >= 0.05)
    return false

  //Function body
  //1. Microscopic pinholes (< 0,25 km2 and < 120 m effective width)
  if (hole.area_km2 < 0.25 && hole.eff_width_m < 120)
    return true

  //2. Low-vertex triangular/quadrilateral union gaps
  if (hole.verts <= 4 && hole.area_km2 < 2.5 && (hole.eff_width_m < 280 || hole.compactness < 0.30))
    return true

  //3. 5-8 vertex narrow union-seam slivers
  if (hole.verts <= 8 && hole.area_km2 < 1.0 && hole.eff_width_m < 180 && hole.compactness < 0.35)
    return true

  //4. Long razor-thin seam cracks (any vertex count)
  if (hole.eff_width_m < 160 && hole.compactness < 0.05 && hole.area_km2 < 25)
    return true

  if (hole.eff_width_m < 60 && hole.area_km2 < 25)
    return true

  //Return statement
  return false
}

/**
 * Checks whether a candidate hole is spatially and temporally occupied by another entity's outer ring
 * (protecting genuine small enclaves from accidental sliver closure).
 *
 * @param {Map<string, IndexedOuterRing[]>} arg0_grid
 * @param {string} arg1_entity_id
 * @param {number} arg2_start_ts
 * @param {number} arg3_end_ts
 * @param {RingMetricSummary} arg4_hole
 *
 * @returns {boolean}
 */
function isHoleOccupiedByEnclave (
  arg0_grid: Map<string, IndexedOuterRing[]>,
  arg1_entity_id: string,
  arg2_start_ts: number,
  arg3_end_ts: number,
  arg4_hole: RingMetricSummary
): boolean {
  //Convert from parameters
  let end_ts = arg3_end_ts
  let entity_id = arg1_entity_id
  let grid = arg0_grid
  let hole = arg4_hole
  let start_ts = arg2_start_ts

  //Declare local instance variables
  let gx0 = Math.floor(hole.bbox[0]*2)
  let gx1 = Math.floor(hole.bbox[2]*2)
  let gy0 = Math.floor(hole.bbox[1]*2)
  let gy1 = Math.floor(hole.bbox[3]*2)

  //Guard clauses
  if (gx1 - gx0 > 20 || gy1 - gy0 > 20)
    return false

  //Function body
  for (let y = gy0; y <= gy1; y++) {
    for (let x = gx0; x <= gx1; x++) {
      let cell = grid.get(`${x}_${y}`)
      if (!cell)
        continue
      for (let i = 0; i < cell.length; i++) {
        let rec = cell[i]
        if (rec.entity_id === entity_id)
          continue
        if (Math.min(end_ts, rec.end_ts) <= Math.max(start_ts, rec.start_ts))
          continue
        if (
          rec.bbox[2] < hole.bbox[0] ||
          rec.bbox[0] > hole.bbox[2] ||
          rec.bbox[3] < hole.bbox[1] ||
          rec.bbox[1] > hole.bbox[3]
        ) {
          continue
        }
        let iou = computeBBoxIoU(rec.bbox, hole.bbox)
        if (iou >= 0.30 && rec.area_km2 >= hole.area_km2*0.25 && rec.area_km2 <= hole.area_km2*3.0)
          return true
      }
    }
  }

  //Return statement
  return false
}

/**
 * Cleans degenerate interior sliver holes in a single .naissance file atomically,
 * preserving genuine enclaves via spatial-temporal occupancy checking.
 *
 * @param {string} arg0_file_path
 * @param {boolean} [arg1_dry_run=false]
 *
 * @returns {Promise<SliverCleanupReport>}
 */
export async function cleanNaissanceSliverHoles (
  arg0_file_path: string,
  arg1_dry_run: boolean = false
): Promise<SliverCleanupReport> {
  //Convert from parameters
  let dry_run = Boolean(arg1_dry_run)
  let file_path = path.resolve(arg0_file_path)

  //Declare local instance variables
  let bytes_after: number
  let bytes_before = fs.statSync(file_path).size
  let enclave_protected_holes = 0
  let entities_modified = 0
  let entities_scanned = 0
  let grid = new Map<string, IndexedOuterRing[]>()
  let holes_closed = 0
  let holes_kept_geometric = 0
  let holes_total_before = 0
  let indexed_outer_rings = 0
  let keyframes_modified = 0
  let spotlight: Record<string, { closed: number; enclave_protected: number; kept_geometric: number }> = {}
  let tmp_path = `${file_path}.sliver_clean.tmp`

  //Function body
  //Pass 1: Index outer rings (<= 5 000 km2) into 0,5-deg grid for enclave occupancy protection
  let rl1 = readline.createInterface({
    crlfDelay: Infinity,
    input: fs.createReadStream(file_path, 'utf8'),
  })
  for await (let line of rl1) {
    let trimmed = line.trim()
    if (!trimmed.startsWith('"') || trimmed.startsWith('"map_settings"'))
      continue
    let m = trimmed.match(/^"([^"]+)":(\{.+\}),?$/)
    if (!m)
      continue
    let ent: any
    try {
      ent = JSON.parse(m[2])
    } catch {
      continue
    }
    let entity_id = m[1]
    let intervals = extractGeometryIntervals(ent.history)
    for (let i = 0; i < intervals.length; i++) {
      let iv = intervals[i]
      let polys = iv.geom.type === 'Polygon'
        ? [iv.geom.coordinates]
        : (iv.geom.type === 'MultiPolygon' ? iv.geom.coordinates : [])
      for (let x = 0; x < polys.length; x++) {
        let poly = polys[x]
        if (!Array.isArray(poly) || !poly[0])
          continue
        let outer_m = computeRingMetrics(poly[0])
        if (outer_m.area_km2 <= 0 || outer_m.area_km2 > 5000)
          continue
        let gx0 = Math.floor(outer_m.bbox[0]*2)
        let gx1 = Math.floor(outer_m.bbox[2]*2)
        let gy0 = Math.floor(outer_m.bbox[1]*2)
        let gy1 = Math.floor(outer_m.bbox[3]*2)
        if (gx1 - gx0 > 20 || gy1 - gy0 > 20)
          continue
        let rec: IndexedOuterRing = {
          area_km2: outer_m.area_km2,
          bbox: outer_m.bbox,
          end_ts: iv.end_ts,
          entity_id,
          start_ts: iv.start_ts,
        }
        for (let gy = gy0; gy <= gy1; gy++) {
          for (let gx = gx0; gx <= gx1; gx++) {
            let cell_key = `${gx}_${gy}`
            let arr = grid.get(cell_key)
            if (!arr) {
              arr = []
              grid.set(cell_key, arr)
            }
            arr.push(rec)
          }
        }
        indexed_outer_rings++
      }
    }
  }

  //Pass 2: Stream file line-by-line, closing degenerate sliver holes and preserving all other content verbatim
  let out_stream = dry_run ? null : fs.createWriteStream(tmp_path, { encoding: 'utf8' })
  let writeLine = async function (arg0_text: string): Promise<void> {
    if (!out_stream)
      return
    if (!out_stream.write(arg0_text)) {
      await new Promise<void>((arg0_resolve) => {
        out_stream!.once('drain', arg0_resolve)
      })
    }
  }

  let rl2 = readline.createInterface({
    crlfDelay: Infinity,
    input: fs.createReadStream(file_path, 'utf8'),
  })
  let is_first_line = true

  for await (let line of rl2) {
    let prefix_nl = is_first_line ? '' : '\n'
    is_first_line = false
    let trimmed = line.trim()

    if (!trimmed.startsWith('"') || trimmed.startsWith('"map_settings"')) {
      await writeLine(`${prefix_nl}${line}`)
      continue
    }

    let m = line.match(/^(\s*)"([^"]+)":(\{.+\})(,?)\s*$/)
    if (!m) {
      await writeLine(`${prefix_nl}${line}`)
      continue
    }

    entities_scanned++
    let indent = m[1]
    let entity_id = m[2]
    let raw_json = m[3]
    let trailing_comma = m[4]
    let ent: any
    try {
      ent = JSON.parse(raw_json)
    } catch {
      await writeLine(`${prefix_nl}${line}`)
      continue
    }

    let intervals = extractGeometryIntervals(ent.history)
    let entity_changed = false

    for (let i = 0; i < intervals.length; i++) {
      let iv = intervals[i]
      let g = iv.geom
      let kf_changed = false

      let filterPolygonRings = function (arg0_poly_rings: any[]): any[] {
        if (!Array.isArray(arg0_poly_rings) || arg0_poly_rings.length <= 1)
          return arg0_poly_rings

        let outer_m = computeRingMetrics(arg0_poly_rings[0])
        let next_rings: any[] = [arg0_poly_rings[0]]

        for (let h = 1; h < arg0_poly_rings.length; h++) {
          holes_total_before++
          let hole_ring = arg0_poly_rings[h]
          let hole_m = computeRingMetrics(hole_ring)
          let action: 'closed' | 'enclave_protected' | 'kept_geometric' = 'kept_geometric'

          if (isGeometricSliverHole(hole_m, outer_m.area_km2)) {
            if (hole_m.area_km2 >= 0.01 && isHoleOccupiedByEnclave(grid, entity_id, iv.start_ts, iv.end_ts, hole_m)) {
              enclave_protected_holes++
              action = 'enclave_protected'
              next_rings.push(hole_ring)
            } else {
              holes_closed++
              action = 'closed'
              kf_changed = true
            }
          } else {
            holes_kept_geometric++
            next_rings.push(hole_ring)
          }

          if (/sr bosnia|bosnia and herzegovina|sr croatia|sr serbia|sr montenegro|brandenburg|emilia-romagna|flemish region|lower austria|wiesbaden|krasnogorsky|rinds hundred|deogir/i.test(iv.name)) {
            if (!spotlight[iv.name])
              spotlight[iv.name] = { closed: 0, enclave_protected: 0, kept_geometric: 0 }
            spotlight[iv.name][action]++
          }
        }
        return next_rings
      }

      if (g.type === 'Polygon') {
        let cleaned_poly = filterPolygonRings(g.coordinates)
        if (kf_changed)
          g.coordinates = cleaned_poly
      } else if (g.type === 'MultiPolygon') {
        let next_polys: any[] = []
        for (let p = 0; p < g.coordinates.length; p++)
          next_polys.push(filterPolygonRings(g.coordinates[p]))
        if (kf_changed)
          g.coordinates = next_polys
      }

      if (kf_changed) {
        keyframes_modified++
        entity_changed = true
      }
    }

    if (entity_changed) {
      entities_modified++
      await writeLine(`${prefix_nl}${indent}"${entity_id}":${JSON.stringify(ent)}${trailing_comma}`)
    } else {
      await writeLine(`${prefix_nl}${line}`)
    }
  }

  if (out_stream) {
    await new Promise<void>((arg0_resolve, arg1_reject) => {
      out_stream!.on('error', arg1_reject)
      out_stream!.end(arg0_resolve)
    })
    fs.renameSync(tmp_path, file_path)
    bytes_after = fs.statSync(file_path).size
  } else {
    bytes_after = bytes_before
  }

  //Return statement
  return {
    bytes_after,
    bytes_before,
    enclave_protected_holes,
    entities_modified,
    entities_scanned,
    file: file_path,
    holes_closed,
    holes_kept_geometric,
    holes_total_before,
    indexed_outer_rings,
    keyframes_modified,
    spotlight,
  }
}

/**
 * CLI entrypoint: cleans ADM1 and ADM2 .naissance files in SVEA saves (if present)
 * and Dataview data/atlas, and writes a JSON diagnostic report.
 *
 * @returns {Promise<void>}
 */
async function main (): Promise<void> {
  //Declare local instance variables
  let args = process.argv.slice(2)
  let defines = FilepathDefines.get()
  let dry_run = args.includes('--dry-run')
  let reports: SliverCleanupReport[] = []
  let svea_saves_dir = path.join(defines.root_folders.svea, 'saves')
  let target_files: Array<{ dst?: string; src: string }> = []

  //Function body
  let adm1_dv = path.resolve(defines.filepaths.atlas_adm1)
  let adm2_dv = path.resolve(defines.filepaths.atlas_adm2)
  let adm1_svea = path.resolve(path.join(svea_saves_dir, 'atlas_adm1.naissance'))
  let adm2_svea = path.resolve(path.join(svea_saves_dir, 'atlas_adm2.naissance'))

  if (fs.existsSync(adm1_svea))
    target_files.push({ dst: fs.existsSync(adm1_dv) ? adm1_dv : undefined, src: adm1_svea })
  else if (fs.existsSync(adm1_dv))
    target_files.push({ src: adm1_dv })

  if (fs.existsSync(adm2_svea))
    target_files.push({ dst: fs.existsSync(adm2_dv) ? adm2_dv : undefined, src: adm2_svea })
  else if (fs.existsSync(adm2_dv))
    target_files.push({ src: adm2_dv })

  for (let i = 0; i < target_files.length; i++) {
    let item = target_files[i]
    let t0 = Date.now()
    console.log(`[CleanAdmSlivers] Processing ${item.src}${dry_run ? ' (DRY RUN)' : ''}...`)
    let report = await cleanNaissanceSliverHoles(item.src, dry_run)
    reports.push(report)
    let saved_mb = ((report.bytes_before - report.bytes_after)/(1024*1024)).toFixed(2)
    console.log(
      `[CleanAdmSlivers] ${path.basename(item.src)}: closed ${report.holes_closed}/${report.holes_total_before} holes ` +
      `(protected ${report.enclave_protected_holes} enclaves, kept ${report.holes_kept_geometric} valid holes, ` +
      `${report.entities_modified} entities modified, saved ${saved_mb} MB in ${((Date.now() - t0)/1000).toFixed(1)}s).`
    )
    if (!dry_run && item.dst && path.resolve(item.dst) !== path.resolve(item.src)) {
      fs.copyFileSync(item.src, item.dst)
      console.log(`[CleanAdmSlivers] Synced cleaned ${path.basename(item.src)} -> ${item.dst}`)
    }
  }

  let diag_path = path.resolve(FilepathDefines.getProjectRoot(), 'tests/diagnostics/adm_sliver_cleanup_report.json')
  if (!fs.existsSync(path.dirname(diag_path)))
    fs.mkdirSync(path.dirname(diag_path), { recursive: true })
  fs.writeFileSync(diag_path, JSON.stringify({
    dry_run,
    generated_at_gmt0: new Date().toISOString(),
    reports,
  }, null, 2))
  console.log(`[CleanAdmSlivers] Wrote diagnostic report to ${diag_path}`)
}

main().catch((arg0_err) => {
  console.error('[CleanAdmSlivers] Fatal error:', arg0_err)
  process.exit(1)
})
