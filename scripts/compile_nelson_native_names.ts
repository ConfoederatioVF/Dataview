/**
 * Compiles all non-settled indigenous/people-group labels from Nelson's worldhistorymaps.com
 * SVG archive (`F:/Active Projects/Project 1509 - SVEA/histmap/1.data_raw/polities_Nelson/`)
 * and companion gazetteer (`index.htm`) into a compact spatiotemporal cache at
 * `data/atlas/nelson_native_names.json.gz`.
 *
 * Calibrates exact Winkel Tripel inverse projection parameters against Natural Earth 50m
 * coastlines in `WA2000.svg` and writes a residual diagnostic report to
 * `tests/diagnostics/nelson_projection_residuals.json`.
 *
 * Usage:
 *   npm run compile:nelson
 *
 * @module scripts/compile_nelson_native_names
 */

import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import JSON5 from 'json5'
import { FilepathDefines } from '../core/server/filepath_defines.ts'
import { compilePotteryCultureTracksAsync } from './pottery_culture_native_names_compiler.ts'

interface WinkelCalibration {
  ax: number
  ay: number
  bx: number
  by: number
  lon0: number
  medianErrorDeg: number
  phi1Deg: number
  rmseDeg: number
  sampleCount: number
}

interface ActiveIntervalTrack {
  end_year: number
  font_size_sum: number
  last_svg_idx: number
  lat_sum: number
  lon_sum: number
  name: string
  samples: number
  start_year: number
}

let DEG = Math.PI/180
let SUBSISTENCE_RE = /hunter\s*gatherer|nomadic\s*herder|rural\s*farmer|mixed\s*hunter|mixed\s*farmer|mostly\s*farmer|mostly\s*herder|some\s*herder|some\s*farmer|hunters?\s+and\s+farmers?|farmers?\s+and\s+herders?|herders?\s+and\s+farmers?|forager|pastoral/i
let SETTLED_POLITY_RE = /\b(colony|province|territory|kingdom|empire|dynasty|sultanate|emirate|republic|duchy|principality|vassal|king|emperor|pasha|sultan|shah|tsar|czar|caliph|local\s+rulers|autonomous|protectorate|viceroyalty|dominion|commonwealth|confederation|free\s+state|municipality|city[- ]state)\b/i
let ARCHAIC_TEXT_RE = /^(eskimos?|lapps?|bushmen|hottentots?|pygmies?|aborigines?)$/i


/**
 * Evaluates forward Winkel Tripel projection `(lon, lat)` -> `(u, v)` in radians.
 *
 * @param {number} arg0_lon
 * @param {number} arg1_lat
 * @param {number} arg2_lon0
 * @param {number} arg3_phi1_deg
 *
 * @returns {[number, number]}
 */
function winkelTripelForward (
  arg0_lon: number,
  arg1_lat: number,
  arg2_lon0: number,
  arg3_phi1_deg: number
): [number, number] {
  //Convert from parameters
  let lat = arg1_lat
  let lon = arg0_lon
  let lon0 = arg2_lon0
  let phi1_deg = arg3_phi1_deg

  //Declare local instance variables
  let dl = ((((lon - lon0 + 540)%360) + 360)%360 - 180)*DEG
  let phi = Math.max(-89.99, Math.min(89.99, lat))*DEG
  let phi1 = phi1_deg*DEG
  let cos_phi = Math.cos(phi)
  let cos_dl2 = Math.cos(dl*0.5)
  let alpha = Math.acos(Math.max(-1, Math.min(1, cos_phi*cos_dl2)))
  let sinc = alpha < 1e-9 ? 1 : Math.sin(alpha)/alpha
  let u = 0.5*(dl*Math.cos(phi1) + (2*cos_phi*Math.sin(dl*0.5))/sinc)
  let v = 0.5*(phi + Math.sin(phi)/sinc)

  //Return statement
  return [u, v]
}


/**
 * Inverts Winkel Tripel SVG pixel coordinates `(x, y)` back to WGS84 `[lon, lat]` via 2D Newton-Raphson.
 *
 * @param {number} arg0_x
 * @param {number} arg1_y
 * @param {WinkelCalibration} arg2_cal
 *
 * @returns {[number, number] | null}
 */
function invertWinkelTripel (
  arg0_x: number,
  arg1_y: number,
  arg2_cal: WinkelCalibration
): [number, number] | null {
  //Convert from parameters
  let cal = arg2_cal
  let x = arg0_x
  let y = arg1_y

  //Declare local instance variables
  let target_u = (x - cal.bx)/cal.ax
  let target_v = (y - cal.by)/cal.ay
  let cos_phi1 = Math.cos(cal.phi1Deg*DEG)

  //Initial guess (equirectangular approximation)
  let lam = target_u/Math.max(0.25, cos_phi1)
  let phi = target_v
  phi = Math.max(-Math.PI*0.495, Math.min(Math.PI*0.495, phi))
  lam = Math.max(-Math.PI, Math.min(Math.PI, lam))

  //Function body
  let eps = 1e-6
  for (let i = 0; i < 16; i++) {
    let lon_deg = cal.lon0 + lam/DEG
    let lat_deg = phi/DEG
    let [u0, v0] = winkelTripelForward(lon_deg, lat_deg, cal.lon0, cal.phi1Deg)
    let du = u0 - target_u
    let dv = v0 - target_v
    if (Math.hypot(du, dv) < 1e-9)
      break

    let [u_dl, v_dl] = winkelTripelForward(lon_deg + eps/DEG, lat_deg, cal.lon0, cal.phi1Deg)
    let [u_dp, v_dp] = winkelTripelForward(lon_deg, lat_deg + eps/DEG, cal.lon0, cal.phi1Deg)
    let dudl = (u_dl - u0)/eps
    let dudp = (u_dp - u0)/eps
    let dvdl = (v_dl - v0)/eps
    let dvdp = (v_dp - v0)/eps
    let det = dudl*dvdp - dudp*dvdl
    if (Math.abs(det) < 1e-12)
      break

    let step_l = (dvdp*du - dudp*dv)/det
    let step_p = (-dvdl*du + dudl*dv)/det
    lam = Math.max(-Math.PI*1.02, Math.min(Math.PI*1.02, lam - step_l))
    phi = Math.max(-Math.PI*0.499, Math.min(Math.PI*0.499, phi - step_p))
  }

  let lon = (((cal.lon0 + lam/DEG) + 540)%360) - 180
  let lat = phi/DEG
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > 89.5)
    return null

  //Return statement
  return [lon, lat]
}


/**
 * Computes bounding box of an SVG path `d` string.
 *
 * @param {string} arg0_d
 *
 * @returns {{ cx: number; cy: number; maxx: number; maxy: number; minx: number; miny: number } | null}
 */
function parseSvgPathBBox (
  arg0_d: string
): { cx: number; cy: number; maxx: number; maxy: number; minx: number; miny: number } | null {
  //Convert from parameters
  let tok = arg0_d.match(/[a-zA-Z]|[-+]?[0-9]*\.?[0-9]+/g)

  //Guard clauses
  if (!tok)
    return null

  //Declare local instance variables
  let cmd = 'M'
  let i = 0
  let maxx = -Infinity
  let maxy = -Infinity
  let minx = Infinity
  let miny = Infinity
  let sx = 0
  let sy = 0
  let x = 0
  let y = 0

  //Function body
  for (; i < tok.length; ) {
    if (/^[a-zA-Z]$/.test(tok[i])) {
      cmd = tok[i++]
      if (cmd === 'z' || cmd === 'Z') {
        x = sx
        y = sy
      }
      continue
    }
    if (cmd === 'M') {
      x = Number(tok[i++])
      y = Number(tok[i++])
      sx = x
      sy = y
      cmd = 'L'
    } else if (cmd === 'm') {
      x += Number(tok[i++])
      y += Number(tok[i++])
      sx = x
      sy = y
      cmd = 'l'
    } else if (cmd === 'L') {
      x = Number(tok[i++])
      y = Number(tok[i++])
    } else if (cmd === 'l') {
      x += Number(tok[i++])
      y += Number(tok[i++])
    } else if (cmd === 'H') {
      x = Number(tok[i++])
    } else if (cmd === 'h') {
      x += Number(tok[i++])
    } else if (cmd === 'V') {
      y = Number(tok[i++])
    } else if (cmd === 'v') {
      y += Number(tok[i++])
    } else {
      i++
      continue
    }
    if (x < minx) minx = x
    if (x > maxx) maxx = x
    if (y < miny) miny = y
    if (y > maxy) maxy = y
  }

  //Return statement
  return minx < Infinity
    ? { cx: (minx + maxx)*0.5, cy: (miny + maxy)*0.5, maxx, maxy, minx, miny }
    : null
}


/**
 * Calibrates exact Winkel Tripel parameters against Natural Earth 50m polygons in `WA2000.svg`,
 * trimming geopolitical border-change outliers (e.g. pre-2011 Sudan, sub-Antarctic islands).
 *
 * @param {string} arg0_nelson_dir
 * @param {string} arg1_ne_path
 * @param {string} arg2_diag_out
 *
 * @returns {WinkelCalibration}
 */
function calibrateNelsonProjection (
  arg0_nelson_dir: string,
  arg1_ne_path: string,
  arg2_diag_out: string
): WinkelCalibration {
  //Convert from parameters
  let diag_out = arg2_diag_out
  let ne_path = arg1_ne_path
  let nelson_dir = arg0_nelson_dir

  //Declare local instance variables
  let wa2000_path = path.join(nelson_dir, 'WA2000.svg')

  //Fallback to exact analytical National Geographic Winkel Tripel on 54000x32400 if files missing
  if (!fs.existsSync(wa2000_path) || !fs.existsSync(ne_path)) {
    return {
      ax: 54000/(2*(1 + Math.PI*0.5)),
      ay: -32400/Math.PI,
      bx: 27000,
      by: 16200,
      lon0: 11.0,
      medianErrorDeg: 0,
      phi1Deg: Math.acos(2/Math.PI)/DEG,
      rmseDeg: 0,
      sampleCount: 0,
    }
  }

  let svg = fs.readFileSync(wa2000_path, 'utf8')
  let ne = JSON.parse(fs.readFileSync(ne_path, 'utf8'))
  let ctry_g = svg.match(/<g id="ctry"[^>]*>([\s\S]*?)<\/g>/)?.[1] || ''
  let svg_bboxes = new Map<string, { cx: number; cy: number; maxx: number; maxy: number; minx: number; miny: number }>()

  //Function body
  for (let m of ctry_g.matchAll(/<path\s+id="([^"]+)"[^>]*d="([^"]+)"/g)) {
    let slug = m[1].replace(/^\d+-/, '').toLowerCase().trim()
    let bb = parseSvgPathBBox(m[2])
    if (!bb)
      continue
    let prev = svg_bboxes.get(slug)
    if (!prev) {
      svg_bboxes.set(slug, bb)
    } else {
      prev.minx = Math.min(prev.minx, bb.minx)
      prev.maxx = Math.max(prev.maxx, bb.maxx)
      prev.miny = Math.min(prev.miny, bb.miny)
      prev.maxy = Math.max(prev.maxy, bb.maxy)
      prev.cx = (prev.minx + prev.maxx)*0.5
      prev.cy = (prev.miny + prev.maxy)*0.5
    }
  }

  let getNeLargestRingBBox = (arg0_name: string) => {
    let feat = ne.features.find((arg0_f: any) => {
      let n = String(arg0_f.properties?.NAME || arg0_f.properties?.ADMIN || arg0_f.properties?.name || '').toLowerCase()
      return n === arg0_name.toLowerCase()
    })
    if (!feat)
      return null
    let geom = feat.geometry
    let polys: number[][][][] = geom.type === 'Polygon'
      ? [geom.coordinates]
      : (geom.type === 'MultiPolygon' ? geom.coordinates : [])
    let best_ring: number[][] | null = null
    let best_span = -1
    for (let i = 0; i < polys.length; i++) {
      let ring = polys[i][0]
      if (!ring || ring.length < 3)
        continue
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
      for (let p = 0; p < ring.length; p++) {
        if (ring[p][0] < x0) x0 = ring[p][0]
        if (ring[p][0] > x1) x1 = ring[p][0]
        if (ring[p][1] < y0) y0 = ring[p][1]
        if (ring[p][1] > y1) y1 = ring[p][1]
      }
      let span = (x1 - x0)*(y1 - y0)
      if (span > best_span) {
        best_span = span
        best_ring = ring
      }
    }
    if (!best_ring)
      return null
    let minx = Infinity, maxx = -Infinity, miny = Infinity, maxy = -Infinity
    for (let i = 0; i < best_ring.length; i++) {
      let [lo, la] = best_ring[i]
      if (lo < minx) minx = lo
      if (lo > maxx) maxx = lo
      if (la < miny) miny = la
      if (la > maxy) maxy = la
    }
    return { cx: (minx + maxx)*0.5, cy: (miny + maxy)*0.5 }
  }

  let ref_countries: Array<[string, string]> = [
    ['iceland', 'Iceland'], ['madagascar', 'Madagascar'], ['cuba', 'Cuba'],
    ['sri lanka', 'Sri Lanka'], ['ireland', 'Ireland'], ['uruguay', 'Uruguay'],
    ['paraguay', 'Paraguay'], ['bolivia', 'Bolivia'], ['peru', 'Peru'],
    ['egypt', 'Egypt'], ['nigeria', 'Nigeria'], ['kenya', 'Kenya'],
    ['zimbabwe', 'Zimbabwe'], ['botswana', 'Botswana'], ['namibia', 'Namibia'],
    ['mongolia', 'Mongolia'], ['afghanistan', 'Afghanistan'], ['iran', 'Iran'],
    ['turkey', 'Turkey'], ['romania', 'Romania'], ['poland', 'Poland'],
    ['germany', 'Germany'], ['sweden', 'Sweden'], ['finland', 'Finland'],
    ['thailand', 'Thailand'], ['vietnam', 'Vietnam'], ['taiwan', 'Taiwan'],
    ['colombia', 'Colombia'], ['venezuela', 'Venezuela'], ['mexico', 'Mexico'],
    ['morocco', 'Morocco'], ['algeria', 'Algeria'], ['libya', 'Libya'],
    ['ethiopia', 'Ethiopia'], ['tanzania', 'Tanzania'], ['angola', 'Angola'],
    ['australia', 'Australia'], ['spain', 'Spain'], ['portugal', 'Portugal'],
    ['hungary', 'Hungary'], ['austria', 'Austria'], ['switzerland', 'Switzerland'],
    ['belarus', 'Belarus'], ['ukraine', 'Ukraine'], ['kazakhstan', 'Kazakhstan'],
    ['pakistan', 'Pakistan'], ['nepal', 'Nepal'], ['myanmar', 'Myanmar'],
    ['cambodia', 'Cambodia'], ['ghana', 'Ghana'], ['senegal', 'Senegal'],
    ['guinea', 'Guinea'], ['cameroon', 'Cameroon'], ['gabon', 'Gabon'],
    ['uganda', 'Uganda'], ['zambia', 'Zambia'], ['mozambique', 'Mozambique'],
    ['ecuador', 'Ecuador'], ['guyana', 'Guyana'], ['suriname', 'Suriname'],
  ]

  let pairs: Array<{ lat: number; lon: number; name: string; x: number; y: number }> = []
  for (let i = 0; i < ref_countries.length; i++) {
    let [slug, ne_name] = ref_countries[i]
    let sb = svg_bboxes.get(slug)
    let nb = getNeLargestRingBBox(ne_name)
    if (sb && nb)
      pairs.push({ lat: nb.cy, lon: nb.cx, name: ne_name, x: sb.cx, y: sb.cy })
  }

  let runFit = (arg0_subset: typeof pairs) => {
    let best = { ax: 10502.58, ay: -10313.24, bx: 27000, by: 16200, lon0: 11.0, phi1Deg: 50.467, rmsePx: Infinity }
    for (let lon0 = 9.0; lon0 <= 12.5; lon0 += 0.1) {
      for (let phi1 = 49.0; phi1 <= 52.0; phi1 += 0.1) {
        let n = arg0_subset.length
        let su = 0, sv = 0, sx = 0, sy = 0, suu = 0, svv = 0, sux = 0, svy = 0
        let uv_list: Array<[number, number]> = new Array(n)
        for (let i = 0; i < n; i++) {
          let uv = winkelTripelForward(arg0_subset[i].lon, arg0_subset[i].lat, lon0, phi1)
          uv_list[i] = uv
          su += uv[0]
          sv += uv[1]
          sx += arg0_subset[i].x
          sy += arg0_subset[i].y
          suu += uv[0]*uv[0]
          svv += uv[1]*uv[1]
          sux += uv[0]*arg0_subset[i].x
          svy += uv[1]*arg0_subset[i].y
        }
        let ax = (n*sux - su*sx)/(n*suu - su*su)
        let bx = (sx - ax*su)/n
        let ay = (n*svy - sv*sy)/(n*svv - sv*sv)
        let by = (sy - ay*sv)/n
        let err2 = 0
        for (let i = 0; i < n; i++) {
          let dx = (ax*uv_list[i][0] + bx) - arg0_subset[i].x
          let dy = (ay*uv_list[i][1] + by) - arg0_subset[i].y
          err2 += dx*dx + dy*dy
        }
        let rmse_px = Math.sqrt(err2/n)
        if (rmse_px < best.rmsePx)
          best = { ax, ay, bx, by, lon0: Number(lon0.toFixed(2)), phi1Deg: Number(phi1.toFixed(2)), rmsePx: rmse_px }
      }
    }
    return best
  }

  //Two-pass trimmed least squares (rejecting top 15% mismatched coastline/island bboxes)
  let pass1 = runFit(pairs)
  let scored = pairs.map((arg0_p) => {
    let [u, v] = winkelTripelForward(arg0_p.lon, arg0_p.lat, pass1.lon0, pass1.phi1Deg)
    let px = pass1.ax*u + pass1.bx
    let py = pass1.ay*v + pass1.by
    return { errPx: Math.hypot(px - arg0_p.x, py - arg0_p.y), pair: arg0_p }
  }).sort((arg0_a, arg1_b) => arg0_a.errPx - arg1_b.errPx)

  let keep_n = Math.max(12, Math.floor(scored.length*0.85))
  let trimmed = scored.slice(0, keep_n).map((arg0_s) => arg0_s.pair)
  let pass2 = runFit(trimmed)

  let cal: WinkelCalibration = {
    ax: pass2.ax,
    ay: pass2.ay,
    bx: pass2.bx,
    by: pass2.by,
    lon0: pass2.lon0,
    medianErrorDeg: 0,
    phi1Deg: pass2.phi1Deg,
    rmseDeg: 0,
    sampleCount: trimmed.length,
  }

  let residuals_deg: Array<{ errDeg: number; lat: number; lon: number; name: string; predLat: number; predLon: number }> = []
  for (let i = 0; i < trimmed.length; i++) {
    let p = trimmed[i]
    let inv = invertWinkelTripel(p.x, p.y, cal)
    if (!inv)
      continue
    let err_deg = Math.hypot((inv[0] - p.lon)*Math.cos(p.lat*DEG), inv[1] - p.lat)
    residuals_deg.push({
      errDeg: Number(err_deg.toFixed(4)),
      lat: Number(p.lat.toFixed(3)),
      lon: Number(p.lon.toFixed(3)),
      name: p.name,
      predLat: Number(inv[1].toFixed(3)),
      predLon: Number(inv[0].toFixed(3)),
    })
  }
  residuals_deg.sort((arg0_a, arg1_b) => arg0_a.errDeg - arg1_b.errDeg)
  cal.medianErrorDeg = residuals_deg.length > 0 ? residuals_deg[Math.floor(residuals_deg.length*0.5)].errDeg : 0
  cal.rmseDeg = residuals_deg.length > 0
    ? Number(Math.sqrt(residuals_deg.reduce((arg0_s, arg1_r) => arg0_s + arg1_r.errDeg*arg1_r.errDeg, 0)/residuals_deg.length).toFixed(4))
    : 0

  let diag_dir = path.dirname(diag_out)
  if (!fs.existsSync(diag_dir))
    fs.mkdirSync(diag_dir, { recursive: true })
  fs.writeFileSync(diag_out, JSON.stringify({ calibration: cal, residuals: residuals_deg }, null, 2), 'utf8')

  //Return statement
  return cal
}


/**
 * Parses `index.htm` companion gazetteer to build an index of non-settled people groups
 * (hunter-gatherers, nomadic herders, non-state rural farmers, mixed subsistence groups).
 *
 * @param {string} arg0_index_path
 *
 * @returns {Set<string>}
 */
function parseGazetteerNonSettledNames (arg0_index_path: string): Set<string> {
  //Convert from parameters
  let index_path = arg0_index_path

  //Declare local instance variables
  let non_settled = new Set<string>()

  //Guard clauses
  if (!fs.existsSync(index_path))
    return non_settled

  //Function body
  let html = fs.readFileSync(index_path, 'utf8')
  let ca_idx = html.search(/<A NAME=CA>/i)
  let gaz_body = ca_idx >= 0 ? html.slice(ca_idx) : html
  let entries = gaz_body.split(/<BR\s*\/?>/i)

  for (let i = 0; i < entries.length; i++) {
    let raw = entries[i]
    if (!raw.includes('Location:'))
      continue
    let clean = raw.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim()
    if (!SUBSISTENCE_RE.test(clean))
      continue
    let first_comma = clean.indexOf(',')
    if (first_comma <= 0)
      continue
    let raw_name = clean.slice(0, first_comma).trim()
    let norm = raw_name.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase()
    if (norm.length >= 2)
      non_settled.add(norm)
    //Also register alternate name inside parentheses, e.g. "Aborigines (Australian Peoples)"
    let paren_m = raw_name.match(/\(([^)]+)\)/)
    if (paren_m) {
      let alt = paren_m[1].trim().toLowerCase()
      if (alt.length >= 2)
        non_settled.add(alt)
    }
  }

  //Return statement
  return non_settled
}


/**
 * Cleans and resolves the canonical display label for a non-settled people group text node.
 *
 * @param {string} arg0_tspan_text
 * @param {string} arg1_title
 * @param {Record<string, string>} arg2_rename_map
 *
 * @returns {string}
 */
function resolveDisplayName (
  arg0_tspan_text: string,
  arg1_title: string,
  arg2_rename_map: Record<string, string>
): string {
  //Convert from parameters
  let rename_map = arg2_rename_map
  let title = arg1_title
  let tspan_text = arg0_tspan_text.replace(/\s+/g, ' ').trim()

  //Declare local instance variables
  let title_head = title.split(',')[0].replace(/\.\s*$/, '').replace(/\s+/g, ' ').trim()
  let chosen = tspan_text

  //Function body
  if (!chosen || ARCHAIC_TEXT_RE.test(chosen)) {
    if (title_head && !ARCHAIC_TEXT_RE.test(title_head))
      chosen = title_head
  }

  //Clean stray trailing punctuation and apply explicit overrides
  chosen = chosen.replace(/[,;:.]+$/, '').trim()
  let low = chosen.toLowerCase()
  if (rename_map[low])
    chosen = rename_map[low]
  else if (title_head && rename_map[title_head.toLowerCase()])
    chosen = rename_map[title_head.toLowerCase()]

  //Return statement
  return chosen
}


/**
 * Parses year integer from a Nelson SVG filename (`WB3000.svg` -> `-3000`, `WA1500.svg` -> `1500`).
 *
 * @param {string} arg0_filename
 *
 * @returns {number | null}
 */
function parseNelsonSvgYear (arg0_filename: string): number | null {
  //Convert from parameters
  let m = arg0_filename.match(/^W([AB])(\d{4})\.svg$/i)

  //Guard clauses
  if (!m)
    return null

  //Declare local instance variables
  let num = parseInt(m[2], 10)
  if (!Number.isFinite(num) || num <= 0)
    return null

  //Return statement
  return m[1].toUpperCase() === 'B' ? -num : num
}


/**
 * Compiles all Nelson SVGs into `data/atlas/nelson_native_names.json.gz`.
 *
 * @returns {Promise<void>}
 */
async function main (): Promise<void> {
  //Declare local instance variables
  let defines = FilepathDefines.get()
  let atlas_dir = defines.root_folders.l_atlas || path.join(FilepathDefines.getProjectRoot(), 'data', 'atlas')
  let diag_out = path.join(FilepathDefines.getProjectRoot(), 'tests', 'diagnostics', 'nelson_projection_residuals.json')
  let ne_path = defines.filepaths.natural_earth
  let nelson_dir = defines.root_folders.nelson_raw || path.resolve('F:/Active Projects/Project 1509 - SVEA/histmap/1.data_raw/polities_Nelson')
  let out_path = defines.filepaths.atlas_nelson_native_names || path.join(atlas_dir, 'nelson_native_names.json.gz')
  let overrides_path = defines.filepaths.atlas_nelson_native_names_overrides || path.join(atlas_dir, 'nelson_native_names_overrides.json5')
  let pottery_path = defines.filepaths.atlas_pottery_culture_native_names || path.join(atlas_dir, 'pottery_culture_native_names.json5')
  let short_names_path = defines.filepaths.atlas_polity_short_names || path.join(atlas_dir, 'polity_short_names.json5')
  let start_ms = Date.now()

  //Guard clauses
  if (!fs.existsSync(nelson_dir)) {
    console.error(`[NelsonCompile] Raw SVG directory not found: ${nelson_dir}. Run scripts/download_nelson_svgs.ts first.`)
    process.exitCode = 1
    return
  }

  //Function body
  let overrides = {
    exclude_names: new Set<string>(),
    include_names: new Set<string>(),
    rename_map: {} as Record<string, string>,
  }
  if (fs.existsSync(overrides_path)) {
    let parsed_ov = JSON5.parse(fs.readFileSync(overrides_path, 'utf8'))
    for (let s of (parsed_ov.exclude_names || []))
      overrides.exclude_names.add(String(s).toLowerCase().trim())
    for (let s of (parsed_ov.include_names || []))
      overrides.include_names.add(String(s).toLowerCase().trim())
    let rm = parsed_ov.rename_map || {}
    for (let k of Object.keys(rm))
      overrides.rename_map[k.toLowerCase().trim()] = String(rm[k]).trim()
  }

  console.log('[NelsonCompile] Step A: Calibrating Winkel Tripel inverse projection on WA2000.svg...')
  let cal = calibrateNelsonProjection(nelson_dir, ne_path, diag_out)
  console.log(
    `[NelsonCompile] Calibration: lon0=${cal.lon0} deg, phi1=${cal.phi1Deg} deg, median=${cal.medianErrorDeg} deg, rmse=${cal.rmseDeg} deg (n=${cal.sampleCount}).`
  )

  console.log('[NelsonCompile] Step B: Parsing companion gazetteer (index.htm)...')
  let gazetteer_non_settled = parseGazetteerNonSettledNames(path.join(nelson_dir, 'index.htm'))
  console.log(`[NelsonCompile] Gazetteer tagged ${gazetteer_non_settled.size} non-settled people-group keys.`)

  let svg_files = fs.readdirSync(nelson_dir)
    .map((arg0_f) => ({ file: arg0_f, year: parseNelsonSvgYear(arg0_f) }))
    .filter((arg0_e): arg0_e is { file: string; year: number } => arg0_e.year !== null)
    .sort((arg0_a, arg1_b) => arg0_a.year - arg1_b.year)

  console.log(`[NelsonCompile] Step C: Extracting non-settled people groups from ${svg_files.length} SVGs...`)

  let active_tracks = new Map<string, ActiveIntervalTrack>()
  let finished_tracks: ActiveIntervalTrack[] = []
  let total_extractions = 0

  for (let f_idx = 0; f_idx < svg_files.length; f_idx++) {
    let { file, year } = svg_files[f_idx]
    let svg = fs.readFileSync(path.join(nelson_dir, file), 'utf8')

    let settled_ids = new Set<string>()
    let people_group_ids = new Set<string>()

    for (let gm of svg.matchAll(/<g\s+id="([^"]+)"[^>]*>([\s\S]*?)<\/g>/g)) {
      let gid = gm[1]
      if (gid === 'text')
        continue
      let is_settled_grp = gid === 'ctry' || gid === 'polis' || gid === 'terr' || gid === 'area'
      let is_people_grp = gid === 'tribe' || gid === 'peopl' || gid === 'cultr'
      if (!is_settled_grp && !is_people_grp)
        continue
      for (let im of gm[2].matchAll(/\bid="([^"]+)"/g)) {
        if (is_settled_grp)
          settled_ids.add(im[1])
        else
          people_group_ids.add(im[1])
      }
    }

    let text_g = svg.match(/<g\s+id="text"[^>]*>([\s\S]*?)<\/g>/)?.[1]
    if (!text_g)
      continue

    let seen_this_year = new Set<string>()

    for (let tm of text_g.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/g)) {
      let attrs = tm[1]
      let inner = tm[2]

      let op_str = attrs.match(/\bopacity="([^"]+)"/)?.[1]
      if (op_str !== undefined && parseFloat(op_str) < 0.05)
        continue

      let fill = (attrs.match(/\bfill="([^"]+)"/)?.[1] || '').trim().toLowerCase()
      if (fill === 'none')
        continue

      let id = attrs.match(/\bid="([^"]+)"/)?.[1] || ''
      if (id && settled_ids.has(id))
        continue

      let title = (inner.match(/<title>([^<]*)<\/title>/)?.[1] || '').trim()
      let raw_text = inner
        .replace(/<title>[\s\S]*?<\/title>/g, '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&apos;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/\s+/g, ' ')
        .trim()

      let title_head = title.split(',')[0].replace(/\.\s*$/, '').replace(/\s+/g, ' ').trim()
      let norm_title = title_head.toLowerCase()
      let norm_text = raw_text.toLowerCase()

      if (overrides.exclude_names.has(norm_title) || overrides.exclude_names.has(norm_text))
        continue

      let has_subsistence = SUBSISTENCE_RE.test(title)
      let in_people_grp = Boolean(id && people_group_ids.has(id))
      let in_gazetteer = gazetteer_non_settled.has(norm_title) || gazetteer_non_settled.has(norm_text)
      let has_people_suffix = /\bpeoples?$/i.test(title_head) || /\bpeoples?$/i.test(raw_text)
      let force_include = overrides.include_names.has(norm_title) || overrides.include_names.has(norm_text)

      //Exclude settled political units unless they explicitly carry non-settled subsistence tags or tribe/peopl/cultr group membership
      if (!has_subsistence && !in_people_grp && !force_include && SETTLED_POLITY_RE.test(title))
        continue

      let is_non_settled = in_people_grp || has_subsistence || in_gazetteer || has_people_suffix || force_include
      if (!is_non_settled)
        continue

      let display_name = resolveDisplayName(raw_text, title, overrides.rename_map)
      if (!display_name || display_name.length < 2)
        continue
      if (overrides.exclude_names.has(display_name.toLowerCase()))
        continue

      let x = parseFloat(attrs.match(/\bx="([^"]+)"/)?.[1] || 'NaN')
      let y = parseFloat(attrs.match(/\by="([^"]+)"/)?.[1] || 'NaN')
      if (!Number.isFinite(x) || !Number.isFinite(y))
        continue

      let coords = invertWinkelTripel(x, y, cal)
      if (!coords)
        continue
      let [lon, lat] = coords
      let font_size = parseFloat(attrs.match(/\bfont-size="([^"]+)"/)?.[1] || '120')
      if (!Number.isFinite(font_size) || font_size <= 0)
        font_size = 120

      //Deduplicate within same year by (id || name + coarse cell)
      let entity_key = id ? `${id}|${display_name}` : `${display_name}|${Math.round(lon/4)}_${Math.round(lat/4)}`
      if (seen_this_year.has(entity_key))
        continue
      seen_this_year.add(entity_key)
      total_extractions++

      let existing = active_tracks.get(entity_key)
      if (existing) {
        let cur_lon = existing.lon_sum/existing.samples
        let cur_lat = existing.lat_sum/existing.samples
        let moved_far = Math.hypot(lon - cur_lon, lat - cur_lat) > 2.5
        let gap_too_large = (f_idx - existing.last_svg_idx) > 3
        if (!moved_far && !gap_too_large) {
          existing.end_year = year
          existing.last_svg_idx = f_idx
          existing.lon_sum += lon
          existing.lat_sum += lat
          existing.font_size_sum += font_size
          existing.samples++
          continue
        }
        finished_tracks.push(existing)
      }

      active_tracks.set(entity_key, {
        end_year: year,
        font_size_sum: font_size,
        last_svg_idx: f_idx,
        lat_sum: lat,
        lon_sum: lon,
        name: display_name,
        samples: 1,
        start_year: year,
      })
    }

    //Flush tracks not seen for > 3 SVG snapshots
    if (f_idx%50 === 0) {
      for (let [k, tr] of active_tracks.entries()) {
        if ((f_idx - tr.last_svg_idx) > 3) {
          finished_tracks.push(tr)
          active_tracks.delete(k)
        }
      }
    }
  }

  for (let tr of active_tracks.values())
    finished_tracks.push(tr)

  //Load year-varying native name overrides & pre-3000BC extras from data/atlas/polity_short_names.json5
  type YearSlice = [number, number, string | null, number?, number?]
  let native_name_overrides = new Map<string, string | YearSlice[]>()
  let prehistoric_extras: Array<{ fontScale: number; lat: number; lon: number; slices: YearSlice[] }> = []
  if (fs.existsSync(short_names_path)) {
    let parsed_sn = JSON5.parse(fs.readFileSync(short_names_path, 'utf8'))
    let raw_nno = parsed_sn?.nativeNameOverrides || {}
    for (let k of Object.keys(raw_nno)) {
      let lk = k.toLowerCase().trim()
      let val = raw_nno[k]
      if (!lk)
        continue
      if (typeof val === 'string' && val.trim()) {
        native_name_overrides.set(lk, val.trim())
      } else if (Array.isArray(val)) {
        let sl: YearSlice[] = []
        for (let row of val) {
          if (Array.isArray(row) && row.length >= 3 && typeof row[0] === 'number' && typeof row[1] === 'number') {
            let s_lbl = row[2] === null ? null : String(row[2]).trim()
            if (row.length >= 5 && typeof row[3] === 'number' && typeof row[4] === 'number')
              sl.push([row[0], row[1], s_lbl, row[3], row[4]])
            else
              sl.push([row[0], row[1], s_lbl])
          }
        }
        if (sl.length > 0)
          native_name_overrides.set(lk, sl)
      }
    }
    let raw_extras = Array.isArray(parsed_sn?.nativeNamePrehistoricExtras) ? parsed_sn.nativeNamePrehistoricExtras : []
    for (let ex of raw_extras) {
      if (!ex || typeof ex.lon !== 'number' || typeof ex.lat !== 'number')
        continue
      let fscl = typeof ex.font_scale === 'number' ? ex.font_scale : (typeof ex.fontScale === 'number' ? ex.fontScale : 1.0)
      let sl: YearSlice[] = []
      if (Array.isArray(ex.slices)) {
        for (let row of ex.slices) {
          if (Array.isArray(row) && row.length >= 3 && typeof row[0] === 'number' && typeof row[1] === 'number' && row[2])
            sl.push([row[0], row[1], String(row[2]).trim()])
        }
      } else if (typeof ex.name === 'string' && typeof ex.start_year === 'number' && typeof ex.end_year === 'number') {
        sl.push([ex.start_year, ex.end_year, ex.name.trim()])
      }
      if (sl.length > 0)
        prehistoric_extras.push({ fontScale: fscl, lat: ex.lat, lon: ex.lon, slices: sl })
    }
  }

  //Build compact deduplicated name table & numeric tuple intervals (extended back to -10000 / 10000BC)
  let PREHISTORIC_MIN_YEAR = -10000
  let earliest_svg_year = svg_files[0]?.year ?? -3000
  let name_to_idx = new Map<string, number>()
  let names: string[] = []
  let expanded_tracks: Array<{ end_year: number; lat: number; lon: number; name: string; norm_scale: number; start_year: number }> = []

  let emitTrackWithOverrides = (
    arg0_name: string,
    arg1_start: number,
    arg2_end: number,
    arg3_lon: number,
    arg4_lat: number,
    arg5_scale: number
  ) => {
    let lk = arg0_name.toLowerCase().trim()
    let ov = native_name_overrides.get(lk)
    if (!ov) {
      expanded_tracks.push({
        end_year: arg2_end,
        lat: arg4_lat,
        lon: arg3_lon,
        name: arg0_name,
        norm_scale: arg5_scale,
        start_year: arg1_start,
      })
      return
    }
    if (typeof ov === 'string') {
      expanded_tracks.push({
        end_year: arg2_end,
        lat: arg4_lat,
        lon: arg3_lon,
        name: ov,
        norm_scale: arg5_scale,
        start_year: arg1_start,
      })
      return
    }
    //Split track along chronological year slices `[slice_min, slice_max, slice_label, slice_lon?, slice_lat?]`
    let emitted_any = false
    for (let s = 0; s < ov.length; s++) {
      let [s_min, s_max, s_lbl, s_lon, s_lat] = ov[s]
      let lo = Math.max(arg1_start, s_min)
      let hi = Math.min(arg2_end, s_max)
      if (lo > hi)
        continue
      emitted_any = true
      if (s_lbl === null || s_lbl.length === 0)
        continue
      let slice_lon = (typeof s_lon === 'number' && Number.isFinite(s_lon)) ? s_lon : arg3_lon
      let slice_lat = (typeof s_lat === 'number' && Number.isFinite(s_lat)) ? s_lat : arg4_lat
      expanded_tracks.push({
        end_year: hi,
        lat: slice_lat,
        lon: slice_lon,
        name: s_lbl,
        norm_scale: arg5_scale,
        start_year: lo,
      })
    }
    if (!emitted_any) {
      let fallback_slice = arg1_start < ov[0][0] ? ov[0] : ov[ov.length - 1]
      let fallback_lbl = fallback_slice[2]
      if (fallback_lbl) {
        let fb_lon = (typeof fallback_slice[3] === 'number' && Number.isFinite(fallback_slice[3])) ? fallback_slice[3] : arg3_lon
        let fb_lat = (typeof fallback_slice[4] === 'number' && Number.isFinite(fallback_slice[4])) ? fallback_slice[4] : arg4_lat
        expanded_tracks.push({
          end_year: arg2_end,
          lat: fb_lat,
          lon: fb_lon,
          name: fallback_lbl,
          norm_scale: arg5_scale,
          start_year: arg1_start,
        })
      }
    }
  }

  for (let i = 0; i < finished_tracks.length; i++) {
    let tr = finished_tracks[i]
    let avg_lon = tr.lon_sum/tr.samples
    let avg_lat = tr.lat_sum/tr.samples
    let avg_fs = tr.font_size_sum/tr.samples
    let norm_scale = Math.max(0.75, Math.min(1.45, 0.72 + Math.log10(Math.max(20, avg_fs)/20)*0.48))
    let lk = tr.name.toLowerCase().trim()

    //Fix Nelson corner-inset legend placements in the Southern/North Pacific ocean
    if (lk === 'polynesian people' && avg_lat < -45)
      continue
    if (lk === 'melanesian people' && avg_lat < -45) {
      avg_lon = 158.0
      avg_lat = -10.5
    } else if (lk === 'micronesian people' && avg_lat > 45) {
      avg_lon = 150.0
      avg_lat = 8.5
    }

    //Extend baseline earliest Nelson regions (<= -2900) seamlessly back to 10000BC (-10000)
    let eff_start = tr.start_year <= (earliest_svg_year + 100) ? PREHISTORIC_MIN_YEAR : tr.start_year
    //Extend Polynesian Pacific track back to Lapita settlement (-1185) after dropping bogus corner-inset track
    if (lk === 'polynesian people' && tr.start_year === -112)
      eff_start = -1185

    emitTrackWithOverrides(tr.name, eff_start, tr.end_year, avg_lon, avg_lat, norm_scale)
  }

  //Append curated prehistoric extras from polity_short_names.json5 for global 10000BC-3000BC coverage
  for (let i = 0; i < prehistoric_extras.length; i++) {
    let ex = prehistoric_extras[i]
    for (let s = 0; s < ex.slices.length; s++) {
      let [s_min, s_max, s_lbl] = ex.slices[s]
      if (!s_lbl)
        continue
      expanded_tracks.push({
        end_year: s_max,
        lat: ex.lat,
        lon: ex.lon,
        name: s_lbl,
        norm_scale: Math.max(0.75, Math.min(1.45, ex.fontScale)),
        start_year: s_min,
      })
    }
  }

  //Append archaeological pottery culture tracks clipped strictly against Atlas ADM0 unified polities
  console.log('[NelsonCompile] Step D: Compiling pottery culture native names (clipped against Atlas ADM0 unified polities)...')
  let pottery_result = await compilePotteryCultureTracksAsync(pottery_path)
  for (let i = 0; i < pottery_result.tracks.length; i++)
    expanded_tracks.push(pottery_result.tracks[i])
  console.log(
    `[NelsonCompile] Added ${pottery_result.tracks.length} non-polity pottery culture intervals ` +
    `(clipped=${pottery_result.clippedCount}, dropped_in_polity=${pottery_result.droppedCount}).`
  )

  let intervals: Array<[number, number, number, number, number, number]> = []

  //Sort intervals by start_year, then descending font_scale (so major regional peoples win collision ties)
  expanded_tracks.sort((arg0_a, arg1_b) => {
    if (arg0_a.start_year !== arg1_b.start_year)
      return arg0_a.start_year - arg1_b.start_year
    return arg1_b.norm_scale - arg0_a.norm_scale
  })

  for (let i = 0; i < expanded_tracks.length; i++) {
    let tr = expanded_tracks[i]
    let n_idx = name_to_idx.get(tr.name)
    if (n_idx === undefined) {
      n_idx = names.length
      name_to_idx.set(tr.name, n_idx)
      names.push(tr.name)
    }

    intervals.push([
      n_idx,
      tr.start_year,
      tr.end_year,
      Math.round(tr.lon*100),
      Math.round(tr.lat*100),
      Math.round(tr.norm_scale*100),
    ])
  }

  let payload = {
    attribution: 'Labels for indigenous peoples taken from worldhistorymaps.com',
    calibration: {
      lon0: cal.lon0,
      medianErrorDeg: cal.medianErrorDeg,
      phi1Deg: cal.phi1Deg,
      rmseDeg: cal.rmseDeg,
    },
    format: 'nelson_native_names_v2',
    generated_at: new Date().toISOString(),
    intervals,
    max_year: svg_files[svg_files.length - 1]?.year ?? 2013,
    min_year: PREHISTORIC_MIN_YEAR,
    names,
  }

  let out_dir = path.dirname(out_path)
  if (!fs.existsSync(out_dir))
    fs.mkdirSync(out_dir, { recursive: true })

  let gz_buf = zlib.gzipSync(Buffer.from(JSON.stringify(payload), 'utf8'), { level: 9 })
  fs.writeFileSync(out_path, gz_buf)

  let elapsed_s = ((Date.now() - start_ms)/1000).toFixed(1)
  console.log(
    `[NelsonCompile] Wrote ${out_path} (${(gz_buf.byteLength/1024).toFixed(1)} KB gzip) in ${elapsed_s}s: ` +
    `${names.length} unique people groups, ${intervals.length} spatiotemporal intervals (${total_extractions} raw SVG placements).`
  )
}

void main().catch((arg0_err) => {
  console.error('[NelsonCompile] Fatal error:', arg0_err)
  process.exit(1)
})
