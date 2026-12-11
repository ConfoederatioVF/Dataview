import type { StadesterDisplayOptions } from '../geopng/types.ts'
import { projectEqualEarth } from '../geopng/equal_earth.ts'
import type { ColumnarCapitalReconciliationResult } from './stadester_columnar_reconcile.ts'
import {
  getGrowthRgb,
  getGrowthRgbaU32Luts,
  getOptionalPaletteLut,
  getPopRgb,
  getRainbowGrowthLut,
  resolveRegionColorRgb,
  writeGrowthRgba,
} from './stadester_colours.ts'
import {
  computeViewportBoundingBox,
  getZoomPopulationThreshold,
  projectGlobeCoordinates,
  projectMercatorCoordinates,
} from './stadester_heuristics.ts'
import { selectColumnarScreenspaceIndices } from './stadester_screenspace_cull.ts'
import { pickBestCityDisplayName } from './stadester_utils.ts'
import {
  decodeColumnarUtf8String,
  getColumnarOtherNames,
  type StadesterColumnarSlice,
} from './stadester_wire_decoder.ts'
import type {
  ColumnarSpatialGrid,
  WorkerBinaryAttributes,
  WorkerPickBase,
  WorkerPickTable,
  WorkerPlacedLabel,
  WorkerProcessedPoint,
} from './stadester_worker_columnar.ts'

let placed_x1 = new Float32Array(512)
let placed_x2 = new Float32Array(512)
let placed_y1 = new Float32Array(512)
let placed_y2 = new Float32Array(512)
let tmp_slice_to_sel_pos = new Int32Array(0)

export interface ColumnarLayoutRequest {
  bubbleSize: number
  colorMode: 'growth' | 'population' | 'region' | 'continent'
  displayOptions?: StadesterDisplayOptions
  forceEmit?: boolean
  globeViewport: any
  growthPalette: string
  heuristicCulling: boolean
  includePointsArray: boolean
  isMobile: boolean
  labelCollision: boolean
  largeCityContrast: number
  maxCities: number
  opacity: number
  populationPalette: string
  projection: string
  regionPalette: string
  selectedCityKey: string | null
  showCapitals: boolean
  showLabels: boolean
  viewState: any
  windowH: number
  windowW: number
}

export interface ColumnarLayoutOutput {
  binaryAttributes?: WorkerBinaryAttributes
  labels: WorkerPlacedLabel[]
  labelsChanged: boolean
  pickTable?: WorkerPickTable
  points?: WorkerProcessedPoint[]
  pointsChanged: boolean
  selectedCityPoint: WorkerProcessedPoint | null
  totalCount: number
  transfers: Transferable[]
  visibleCount: number
}

let FINE_COLS = 180
let FINE_ROWS = 90
let MACRO_COLS = 36


/**
 * Executes screenspace point selection, zero-allocation styling into transferable GPU buffers,
 * sparse/columnar pick table assembly, and 2-level spatially pruned label placement directly from columnar arrays.
 *
 * @param {StadesterColumnarSlice} arg0_slice
 * @param {ColumnarCapitalReconciliationResult} arg1_reconciled
 * @param {ColumnarSpatialGrid} arg2_grid
 * @param {ColumnarLayoutRequest} arg3_req
 * @param {(arg0_hex?: string, arg1_alpha?: number) => [number, number, number, number] | undefined} arg4_parse_rgba
 * @param {{ current_year: number }} arg5_state
 *
 * @returns {ColumnarLayoutOutput}
 */
export function runColumnarViewportLayout (
  arg0_slice: StadesterColumnarSlice,
  arg1_reconciled: ColumnarCapitalReconciliationResult,
  arg2_grid: ColumnarSpatialGrid,
  arg3_req: ColumnarLayoutRequest,
  arg4_parse_rgba: (arg0_hex?: string, arg1_alpha?: number) => [number, number, number, number] | undefined,
  arg5_state: { current_year: number },
  arg6_options?: { omitPickBase?: boolean; pickBaseGen?: number }
): ColumnarLayoutOutput {
  let grid = arg2_grid
  let layout_opts = arg6_options
  let parseHexColorToRgba = arg4_parse_rgba
  let reconciled = arg1_reconciled
  let req = arg3_req
  let slice = arg0_slice
  let projection = req.projection
  let view_state = req.viewState
  let window_w = req.windowW
  let window_h = req.windowH
  let is_cartesian = (projection === 'EqualEarth' || projection === 'Equirectangular')
  let is_globe = (projection === 'Globe')
  let zoom = view_state?.zoom ?? (is_globe ? 3 : 1.2)
  let zoom_factor = Math.max(1.0, Math.min(1.8, 1.0 + (is_cartesian ? (zoom - 2.8)*0.12 : (is_globe ? (zoom - 3.0)*0.08 : (zoom - 1.2)*0.08))))
  let mobile_scale = req.isMobile ? 0.70 : 1.0
  let min_radius = (req.isMobile ? 2.0 : 3.25)*req.bubbleSize*Math.min(1.4, zoom_factor)
  let max_radius = req.isMobile ? 32.0 : 65.0
  let contrast = req.largeCityContrast
  let fill_alpha = Math.round(255*req.opacity)
  let stroke_alpha = Math.min(255, Math.round(255*Math.min(1.0, req.opacity*1.25)))

  let sel = selectColumnarScreenspaceIndices(slice, reconciled.is_capital, req)
  let raw_selected_idxs = sel.selected_idxs
  let selected_idxs = raw_selected_idxs
  let p_len = selected_idxs.length
  let pops = slice.pops
  let coords = slice.coords
  let growth = slice.growth

  let calcRadius = function (arg0_pop: number): number {
    let ratio = Math.max(0, arg0_pop)/100000
    let scaled_pow = (contrast === 1.0) ? Math.sqrt(ratio) : Math.pow(ratio, 0.5*contrast)
    let pop_scaled = scaled_pow*3.6*req.bubbleSize*mobile_scale
    return Math.max(min_radius, Math.min(max_radius, (min_radius + pop_scaled)*zoom_factor))
  }

  //Painter's order: ascending by population (equivalent to ascending pixelRadius since calcRadius is monotonic in pop)
  let cap_run_end = 0
  let did_merge_own_buf = false
  let non_run_start = 0
  let is_two_desc_runs = true
  for (; cap_run_end < p_len && reconciled.is_capital[selected_idxs[cap_run_end]] === 1;)
    cap_run_end++
  non_run_start = cap_run_end

  for (let i = 1; i < cap_run_end; i++) {
    if (pops[selected_idxs[i - 1]] < pops[selected_idxs[i]]) {
      is_two_desc_runs = false
      break
    }
  }
  if (is_two_desc_runs) {
    for (let i = non_run_start + 1; i < p_len; i++) {
      if (pops[selected_idxs[i - 1]] < pops[selected_idxs[i]]) {
        is_two_desc_runs = false
        break
      }
    }
  }

  if (is_two_desc_runs && p_len > 1) {
    //Reverse-merge two descending runs into ascending order in O(N) with zero JS sort comparator calls
    let merged_order = new Uint32Array(p_len)
    let c_ptr = cap_run_end - 1
    let n_ptr = p_len - 1
    let w_ptr = 0
    for (; c_ptr >= 0 && n_ptr >= non_run_start;) {
      let ci = selected_idxs[c_ptr]
      let ni = selected_idxs[n_ptr]
      if (pops[ci] <= pops[ni]) {
        merged_order[w_ptr++] = ci
        c_ptr--
      } else {
        merged_order[w_ptr++] = ni
        n_ptr--
      }
    }
    for (; c_ptr >= 0;)
      merged_order[w_ptr++] = selected_idxs[c_ptr--]
    for (; n_ptr >= non_run_start;)
      merged_order[w_ptr++] = selected_idxs[n_ptr--]
    selected_idxs = merged_order
    did_merge_own_buf = true
  } else if (p_len > 1) {
    selected_idxs.sort((arg0_a, arg1_b) => (pops[arg0_a] || 0) - (pops[arg1_b] || 0))
  }

  //Precompute label viewport bbox & spatial routing before main loop so `slice_to_sel_pos` can be skipped when unnecessary
  let has_labels = Boolean(req.showLabels && p_len > 0)
  let label_thresholds = has_labels ? getZoomPopulationThreshold(zoom, projection, window_w, window_h, arg5_state.current_year) : null
  let label_bbox: [number, number, number, number] = has_labels
    ? computeViewportBoundingBox(view_state, projection, window_w, window_h)
    : [-180, -90, 180, 90]
  let lbl_w = label_bbox[0]
  let lbl_s = label_bbox[1]
  let lbl_east = label_bbox[2]
  let lbl_n = label_bbox[3]
  let lbl_lat_span = lbl_n - lbl_s
  let lbl_lon_span = (lbl_w <= lbl_east) ? (lbl_east - lbl_w) : ((180 - lbl_w) + (lbl_east + 180))
  let use_spatial = Boolean(has_labels && !is_globe && slice.count > 1000 && grid.grid_indices.length > 0 && (lbl_lon_span < 180 || lbl_lat_span < 120))
  let is_equal_earth = projection === 'EqualEarth'

  //Precompute region/palette LUTs once per layout call (zero tuple allocs inside main point loop)
  let is_growth_mode = req.colorMode === 'growth'
  let growth_u32_luts = is_growth_mode ? getGrowthRgbaU32Luts(req.growthPalette, fill_alpha, stroke_alpha) : null
  let growth_lut = is_growth_mode && !growth_u32_luts && req.growthPalette !== 'Rainbow'
    ? getOptionalPaletteLut(req.growthPalette)
    : null
  let active_growth_lut = is_growth_mode ? (growth_lut || getRainbowGrowthLut()) : null
  let growth_lut_max = growth_u32_luts ? growth_u32_luts.max_idx : (growth_lut ? 255 : 1023)
  let inv_growth_span = growth_lut_max/0.13
  let is_region_mode = (req.colorMode === 'region' || req.colorMode === 'continent')
  let pop_lut = req.colorMode === 'population' ? getOptionalPaletteLut(req.populationPalette) : null
  let region_rgb_lut: Array<[number, number, number]> = []
  if (is_region_mode) {
    for (let r = 0; r < slice.region_dict.length; r++)
      region_rgb_lut.push(resolveRegionColorRgb(slice.region_dict[r], [0, 0], req.regionPalette))
  }

  let bin_positions = new Float32Array(p_len*3)
  let bin_radii = new Float32Array(p_len)
  let bin_fill_colors = new Uint8Array(p_len*4)
  let bin_line_colors = new Uint8Array(p_len*4)
  let transfers: Transferable[] = [
    bin_positions.buffer,
    bin_radii.buffer,
    bin_fill_colors.buffer,
    bin_line_colors.buffer,
  ]

  let processed_points: WorkerProcessedPoint[] | undefined = req.includePointsArray ? new Array(p_len) : undefined
  let pick_table: WorkerPickTable | undefined = undefined
  let k_offs = slice.key_offsets
  let n_offs = slice.name_offsets

  //Track selected position index only when spatial-grid labels, EqualEarth lookup, or selectedCityKey needs it
  let need_sel_pos = Boolean((has_labels && (use_spatial || is_equal_earth)) || req.selectedCityKey)
  if (need_sel_pos) {
    if (tmp_slice_to_sel_pos.length < slice.count)
      tmp_slice_to_sel_pos = new Int32Array(slice.count)
    tmp_slice_to_sel_pos.fill(-1, 0, slice.count)
  }
  let slice_to_sel_pos = tmp_slice_to_sel_pos

  let slice_indices = req.includePointsArray ? null : (did_merge_own_buf ? selected_idxs : new Uint32Array(selected_idxs))
  let pt_is_caps = req.includePointsArray ? null : new Uint8Array(p_len)
  let pt_cap_sids = req.includePointsArray ? null : new Int32Array(p_len)
  if (pt_cap_sids)
    pt_cap_sids.fill(-1)
  let cap_color_by_pick: Record<number, string> = {}
  let cap_of_by_pick: Record<number, string> = {}
  let cap_arr = reconciled.is_capital
  let half_contrast = 0.5*contrast
  let inv_100k = 1/100000
  let is_unit_contrast = contrast === 1.0
  let rad_mul = 3.6*req.bubbleSize*mobile_scale
  let is_growth_fast = Boolean(is_growth_mode && growth_u32_luts && !processed_points && !is_equal_earth)

  if (is_growth_fast && growth_u32_luts) {
    let fill_lut_u32 = growth_u32_luts.fill_u32
    let line_lut_u32 = growth_u32_luts.line_u32
    let grey_fill_u32 = growth_u32_luts.grey_fill_u32
    let grey_line_u32 = growth_u32_luts.grey_line_u32
    let bin_fill_u32 = new Uint32Array(bin_fill_colors.buffer)
    let bin_line_u32 = new Uint32Array(bin_line_colors.buffer)
    let cap_col_map = reconciled.cap_color_by_idx
    let cap_name_map = reconciled.cap_name_by_idx
    let cap_sid_map = reconciled.cap_state_id_by_idx
    for (let i = 0; i < p_len; i++) {
      let s_idx = selected_idxs[i]
      if (need_sel_pos)
        slice_to_sel_pos[s_idx] = i

      let c_lat = coords[s_idx*2]
      let c_lon = coords[s_idx*2 + 1]
      let pop = pops[s_idx]
      let base_r = pop > 0 ? pop*inv_100k : 0
      let scaled_pow = is_unit_contrast ? Math.sqrt(base_r) : Math.pow(base_r, half_contrast)
      let raw_rad = (min_radius + scaled_pow*rad_mul)*zoom_factor
      let rad = raw_rad < min_radius ? min_radius : (raw_rad > max_radius ? max_radius : raw_rad)

      let gr = growth[s_idx]
      if (gr === gr && gr !== Infinity && gr !== -Infinity) {
        let raw_li = (gr + 0.05)*inv_growth_span
        let li = raw_li <= 0 ? 0 : (raw_li >= growth_lut_max ? growth_lut_max : ((raw_li + 0.5) | 0))
        bin_fill_u32[i] = fill_lut_u32[li]
        bin_line_u32[i] = line_lut_u32[li]
      } else {
        bin_fill_u32[i] = grey_fill_u32
        bin_line_u32[i] = grey_line_u32
      }

      bin_positions[i*3] = c_lon
      bin_positions[i*3 + 1] = c_lat
      bin_radii[i] = rad

      if (cap_arr[s_idx] === 1) {
        pt_is_caps![i] = 1
        let cap_sid = cap_sid_map.get(s_idx)
        if (cap_sid !== undefined)
          pt_cap_sids![i] = cap_sid
        let raw_cap_col = cap_col_map.get(s_idx)
        let cap_of_str = cap_name_map.get(s_idx)
        if (raw_cap_col)
          cap_color_by_pick[i] = raw_cap_col
        if (cap_of_str)
          cap_of_by_pick[i] = cap_of_str
      }
    }
  } else {
    for (let i = 0; i < p_len; i++) {
      let s_idx = selected_idxs[i]
      if (need_sel_pos)
        slice_to_sel_pos[s_idx] = i

      let c_lat = coords[s_idx*2]
      let c_lon = coords[s_idx*2 + 1]
      let pop = pops[s_idx]
      let px = c_lon
      let py = c_lat
      if (is_equal_earth) {
        let pr = projectEqualEarth(c_lon, c_lat)
        px = pr[0]
        py = pr[1]
      }

      let rad = calcRadius(pop)
      let r = 255
      let g = 255
      let b = 255
      let col_off = i*4
      if (is_growth_mode) {
        writeGrowthRgba(growth[s_idx], req.growthPalette, bin_fill_colors, bin_line_colors, col_off, fill_alpha, stroke_alpha, growth_lut)
        if (processed_points) {
          r = bin_fill_colors[col_off]
          g = bin_fill_colors[col_off + 1]
          b = bin_fill_colors[col_off + 2]
        }
      } else if (req.colorMode === 'population') {
        if (pop_lut) {
          let p_t = Math.max(0, Math.min(1, (Math.log10(Math.max(1, pop)) - 3.7)/3.6))
          let p_li = Math.min(255, Math.max(0, Math.round(p_t*255)))*3
          r = pop_lut[p_li]
          g = pop_lut[p_li + 1]
          b = pop_lut[p_li + 2]
        } else {
          let rgb = getPopRgb(pop, req.populationPalette)
          r = rgb[0]
          g = rgb[1]
          b = rgb[2]
        }
        bin_fill_colors[col_off] = r
        bin_fill_colors[col_off + 1] = g
        bin_fill_colors[col_off + 2] = b
        bin_fill_colors[col_off + 3] = fill_alpha
        bin_line_colors[col_off] = r
        bin_line_colors[col_off + 1] = g
        bin_line_colors[col_off + 2] = b
        bin_line_colors[col_off + 3] = stroke_alpha
      } else if (is_region_mode) {
        let rid = slice.region_ids[s_idx]
        let rgb = (rid !== 65535 && rid < region_rgb_lut.length)
          ? region_rgb_lut[rid]
          : resolveRegionColorRgb(undefined, [c_lat, c_lon], req.regionPalette)
        r = rgb[0]
        g = rgb[1]
        b = rgb[2]
        bin_fill_colors[col_off] = r
        bin_fill_colors[col_off + 1] = g
        bin_fill_colors[col_off + 2] = b
        bin_fill_colors[col_off + 3] = fill_alpha
        bin_line_colors[col_off] = r
        bin_line_colors[col_off + 1] = g
        bin_line_colors[col_off + 2] = b
        bin_line_colors[col_off + 3] = stroke_alpha
      } else {
        bin_fill_colors[col_off] = 255
        bin_fill_colors[col_off + 1] = 255
        bin_fill_colors[col_off + 2] = 255
        bin_fill_colors[col_off + 3] = fill_alpha
        bin_line_colors[col_off] = 255
        bin_line_colors[col_off + 1] = 255
        bin_line_colors[col_off + 2] = 255
        bin_line_colors[col_off + 3] = stroke_alpha
      }

      bin_positions[i*3] = px
      bin_positions[i*3 + 1] = py
      bin_positions[i*3 + 2] = 0
      bin_radii[i] = rad

      let is_c = cap_arr[s_idx]
      let raw_cap_col = is_c === 1 ? reconciled.cap_color_by_idx.get(s_idx) : undefined
      let cap_of_str = is_c === 1 ? reconciled.cap_name_by_idx.get(s_idx) : undefined
      let cap_sid = is_c === 1 ? reconciled.cap_state_id_by_idx.get(s_idx) : undefined

      if (processed_points) {
        let nm = decodeColumnarUtf8String(slice.name_buf, n_offs, s_idx)
        let c_key = decodeColumnarUtf8String(slice.key_buf, k_offs, s_idx)
        let cid = slice.country_ids[s_idx]
        let rid = slice.region_ids[s_idx]
        let other_names = getColumnarOtherNames(slice, s_idx)
        processed_points[i] = {
          capitalColor: parseHexColorToRgba(raw_cap_col),
          capitalOf: cap_of_str,
          capitalStateId: cap_sid,
          color: [r, g, b, 220],
          coords: [c_lat, c_lon],
          country: (cid !== 65535 && cid < slice.country_dict.length) ? slice.country_dict[cid] : undefined,
          growthRate: growth[s_idx],
          isCapital: is_c === 1,
          key: c_key,
          name: nm,
          other_names,
          pixelRadius: rad,
          population: pop,
          position: [px, py, 0],
          projection,
          rawCapitalColor: raw_cap_col,
          rawCoords: [c_lon, c_lat],
          region: (rid !== 65535 && rid < slice.region_dict.length) ? slice.region_dict[rid] : undefined,
          shortName: pickBestCityDisplayName(nm, other_names, req.displayOptions),
        }
      } else {
        pt_is_caps![i] = is_c
        if (cap_sid !== undefined)
          pt_cap_sids![i] = cap_sid
        if (is_c === 1) {
          if (raw_cap_col)
            cap_color_by_pick[i] = raw_cap_col
          if (cap_of_str)
            cap_of_by_pick[i] = cap_of_str
        }
      }
    }
  }

  if (!req.includePointsArray && slice_indices && pt_is_caps && pt_cap_sids) {
    let pick_base: WorkerPickBase | undefined = undefined
    if (!layout_opts?.omitPickBase) {
      let base_coords = new Float32Array(slice.coords)
      let base_cids = slice.country_ids instanceof Uint8Array
        ? new Uint8Array(slice.country_ids)
        : new Uint16Array(slice.country_ids)
      let base_growth = new Float32Array(slice.growth)
      let base_kbuf = new Uint8Array(slice.key_buf)
      let base_koffs = new Uint32Array(slice.key_offsets)
      let base_nbuf = new Uint8Array(slice.name_buf)
      let base_noffs = new Uint32Array(slice.name_offsets)
      let base_pops = new Float32Array(slice.pops)
      let base_rids = slice.region_ids instanceof Uint8Array
        ? new Uint8Array(slice.region_ids)
        : new Uint16Array(slice.region_ids)
      pick_base = {
        coords: base_coords,
        countryDict: slice.country_dict,
        countryIds: base_cids,
        growthRates: base_growth,
        keyBuf: base_kbuf,
        keyOffsets: base_koffs,
        nameBuf: base_nbuf,
        nameOffsets: base_noffs,
        populations: base_pops,
        regionDict: slice.region_dict,
        regionIds: base_rids,
      }
      transfers.push(
        base_coords.buffer,
        base_cids.buffer,
        base_growth.buffer,
        base_kbuf.buffer,
        base_koffs.buffer,
        base_nbuf.buffer,
        base_noffs.buffer,
        base_pops.buffer,
        base_rids.buffer
      )
    }

    pick_table = {
      capitalColorByIdx: cap_color_by_pick,
      capitalOfByIdx: cap_of_by_pick,
      capitalStateIds: pt_cap_sids,
      isCapitals: pt_is_caps,
      pickBase: pick_base,
      pickBaseGen: layout_opts?.pickBaseGen,
      sliceIndices: slice_indices,
    }
    transfers.push(
      slice_indices.buffer,
      pt_cap_sids.buffer,
      pt_is_caps.buffer
    )
  }

  //4. Hierarchical 2-level spatial pruning + flat L1 collision check for visible city labels (strings decoded ONLY for candidates!)
  let placed_labels: WorkerPlacedLabel[] = []
  if (has_labels && label_thresholds) {
    let thresholds = label_thresholds
    let w = lbl_w
    let s = lbl_s
    let east_bound = lbl_east
    let n_bound = lbl_n
    let apply_pop_floor = false
    let can_stream_raw = Boolean(!use_spatial && is_two_desc_runs && p_len > 1)
    let candidate_slice_idxs: number[] | null = can_stream_raw ? null : []

    if (use_spatial) {
      let intersecting_macro = 0
      let lon_ranges: Array<[number, number]> = (w <= east_bound)
        ? [[Math.max(0, Math.min(FINE_COLS - 1, Math.floor((w + 180)/2))), Math.max(0, Math.min(FINE_COLS - 1, Math.floor((east_bound + 180)/2)))]]
        : [[Math.max(0, Math.min(FINE_COLS - 1, Math.floor((w + 180)/2))), FINE_COLS - 1], [0, Math.max(0, Math.min(FINE_COLS - 1, Math.floor((east_bound + 180)/2)))]]
      let min_cy = Math.max(0, Math.min(FINE_ROWS - 1, Math.floor((s + 90)/2)))
      let max_cy = Math.max(0, Math.min(FINE_ROWS - 1, Math.floor((n_bound + 90)/2)))
      let min_my = Math.floor(min_cy/5)
      let max_my = Math.floor(max_cy/5)

      for (let my = min_my; my <= max_my; my++) {
        for (let r = 0; r < lon_ranges.length; r++) {
          let min_mx = Math.floor(lon_ranges[r][0]/5)
          let max_mx = Math.floor(lon_ranges[r][1]/5)
          for (let mx = min_mx; mx <= max_mx; mx++)
            intersecting_macro += grid.macro_counts[my*MACRO_COLS + mx]
        }
      }

      apply_pop_floor = Boolean(req.heuristicCulling && intersecting_macro > thresholds.maxLabels && thresholds.labelMinPop > 1)
      for (let my = min_my; my <= max_my; my++) {
        let fy_start = Math.max(min_cy, my*5)
        let fy_end = Math.min(max_cy, my*5 + 4)
        for (let r = 0; r < lon_ranges.length; r++) {
          let r_cx_min = lon_ranges[r][0]
          let r_cx_max = lon_ranges[r][1]
          let min_mx = Math.floor(r_cx_min/5)
          let max_mx = Math.floor(r_cx_max/5)
          for (let mx = min_mx; mx <= max_mx; mx++) {
            let mid = my*MACRO_COLS + mx
            if (grid.macro_counts[mid] === 0)
              continue
            if (apply_pop_floor && grid.macro_has_cap[mid] === 0 && grid.macro_max_pop[mid] < thresholds.labelMinPop)
              continue
            let fx_start = Math.max(r_cx_min, mx*5)
            let fx_end = Math.min(r_cx_max, mx*5 + 4)
            for (let cy = fy_start; cy <= fy_end; cy++) {
              for (let cx = fx_start; cx <= fx_end; cx++) {
                let fid = cy*FINE_COLS + cx
                let fl = grid.fine_lens[fid]
                if (fl === 0)
                  continue
                if (apply_pop_floor && grid.fine_has_cap[fid] === 0 && grid.fine_max_pop[fid] < thresholds.labelMinPop)
                  continue
                let fo = grid.fine_offs[fid]
                for (let k = 0; k < fl; k++) {
                  let s_idx = grid.grid_indices[fo + k]
                  if (slice_to_sel_pos[s_idx] === -1)
                    continue
                  let is_c = reconciled.is_capital[s_idx] === 1
                  let pop = pops[s_idx]
                  if (apply_pop_floor && !is_c && pop < thresholds.labelMinPop)
                    break
                  let c_lat = coords[s_idx*2]
                  let c_lon = coords[s_idx*2 + 1]
                  if (w <= east_bound) {
                    if (c_lon < w || c_lon > east_bound || c_lat < s || c_lat > n_bound)
                      continue
                  } else {
                    if ((c_lon < w && c_lon > east_bound) || c_lat < s || c_lat > n_bound)
                      continue
                  }
                  candidate_slice_idxs!.push(s_idx)
                }
              }
            }
          }
        }
      }

      candidate_slice_idxs!.sort((arg0_a, arg1_b) => {
        let ac = reconciled.is_capital[arg0_a]
        let bc = reconciled.is_capital[arg1_b]
        if (ac !== bc)
          return bc - ac
        return pops[arg1_b] - pops[arg0_a]
      })
    } else if (!can_stream_raw) {
      apply_pop_floor = Boolean(req.heuristicCulling && p_len > thresholds.maxLabels && thresholds.labelMinPop > 1)
      let cap_cands: number[] = []
      let non_cands: number[] = []
      let needs_resort = false
      let prev_cap_p = Infinity
      let prev_non_p = Infinity
      for (let i = p_len - 1; i >= 0; i--) {
        let s_idx = selected_idxs[i]
        let c_lat = coords[s_idx*2]
        let c_lon = coords[s_idx*2 + 1]
        if (!is_globe) {
          if (w <= east_bound) {
            if (c_lon < w || c_lon > east_bound || c_lat < s || c_lat > n_bound)
              continue
          } else {
            if ((c_lon < w && c_lon > east_bound) || c_lat < s || c_lat > n_bound)
              continue
          }
        }
        let is_c = reconciled.is_capital[s_idx] === 1
        let pop = pops[s_idx]
        if (apply_pop_floor && !is_c && pop < thresholds.labelMinPop)
          continue
        if (is_c) {
          if (pop > prev_cap_p)
            needs_resort = true
          prev_cap_p = pop
          cap_cands.push(s_idx)
        } else {
          if (pop > prev_non_p)
            needs_resort = true
          prev_non_p = pop
          non_cands.push(s_idx)
        }
      }
      if (needs_resort) {
        cap_cands.sort((arg0_a, arg1_b) => pops[arg1_b] - pops[arg0_a])
        non_cands.sort((arg0_a, arg1_b) => pops[arg1_b] - pops[arg0_a])
      }
      for (let i = 0; i < cap_cands.length; i++)
        candidate_slice_idxs!.push(cap_cands[i])
      for (let i = 0; i < non_cands.length; i++)
        candidate_slice_idxs!.push(non_cands[i])
    } else {
      apply_pop_floor = Boolean(req.heuristicCulling && p_len > thresholds.maxLabels && thresholds.labelMinPop > 1)
    }

    let cand_len = can_stream_raw ? p_len : candidate_slice_idxs!.length
    let effective_max_labels = req.heuristicCulling
      ? thresholds.maxLabels
      : (req.labelCollision ? Math.max(500, thresholds.maxLabels) : Math.min(cand_len, 2000))
    let max_candidates = req.heuristicCulling
      ? Math.min(cand_len, thresholds.maxLabelCandidates)
      : cand_len
    let cell_h = 32
    let cell_w = 72
    let collision_grid: Map<number, number[]> | null = null
    if (placed_x1.length < effective_max_labels) {
      let cap_sz = Math.max(512, effective_max_labels)
      placed_x1 = new Float32Array(cap_sz)
      placed_y1 = new Float32Array(cap_sz)
      placed_x2 = new Float32Array(cap_sz)
      placed_y2 = new Float32Array(cap_sz)
    }
    let placed_n = 0
    let scale = Math.pow(2, zoom)
    let cart_target_x = view_state?.target?.[0] ?? 0
    let cart_target_y = view_state?.target?.[1] ?? 0
    let scanned = 0
    let inv_cell_w = 1/cell_w
    let inv_cell_h = 1/cell_h
    let prefer_least_diacritics = Boolean(req.displayOptions?.prefer_least_diacritics)

    for (let i = 0; i < cand_len && scanned < max_candidates; i++) {
      let s_idx = can_stream_raw ? raw_selected_idxs[i] : candidate_slice_idxs![i]
      let is_c = reconciled.is_capital[s_idx] === 1
      let pop = pops[s_idx]
      let c_lat = coords[s_idx*2]
      let c_lon = coords[s_idx*2 + 1]

      if (can_stream_raw) {
        if (apply_pop_floor && !is_c && pop < thresholds.labelMinPop)
          break
        if (!is_globe) {
          if (w <= east_bound) {
            if (c_lon < w || c_lon > east_bound || c_lat < s || c_lat > n_bound)
              continue
          } else {
            if ((c_lon < w && c_lon > east_bound) || c_lat < s || c_lat > n_bound)
              continue
          }
        }
      }

      scanned++

      let px: number
      let py: number
      let rad: number
      if (need_sel_pos) {
        let sel_pos = slice_to_sel_pos[s_idx]
        px = bin_positions[sel_pos*3]
        py = bin_positions[sel_pos*3 + 1]
        rad = bin_radii[sel_pos]
      } else {
        px = c_lon
        py = c_lat
        let base_r = pop > 0 ? pop*inv_100k : 0
        let scaled_pow = is_unit_contrast ? Math.sqrt(base_r) : Math.pow(base_r, half_contrast)
        let raw_rad = (min_radius + scaled_pow*rad_mul)*zoom_factor
        rad = raw_rad < min_radius ? min_radius : (raw_rad > max_radius ? max_radius : raw_rad)
      }

      let sx: number
      let sy: number
      if (is_globe) {
        let proj = projectGlobeCoordinates(px, py, view_state, window_w, window_h, req.globeViewport)
        if (!proj.is_visible)
          continue
        sx = proj.sx
        sy = proj.sy
      } else if (is_cartesian) {
        sx = window_w/2 + (px - cart_target_x)*scale
        sy = window_h/2 - (py - cart_target_y)*scale
      } else {
        let proj = projectMercatorCoordinates(px, py, view_state, window_w, window_h)
        if (!proj.is_visible)
          continue
        sx = proj.sx
        sy = proj.sy
      }

      if (sx < -80 || sx > window_w + 80 || sy < -40 || sy > window_h + 40)
        continue

      let font_size = Math.max(10, Math.min(15, 9 + Math.log10(Math.max(1000, pop || 1000))*0.9))
      let text_h = font_size + 4
      let box_x1 = sx + rad + 4
      let box_y1 = sy - text_h/2
      let box_y2 = box_y1 + text_h
      let box_x1_m4 = box_x1 - 4
      let box_y1_m2 = box_y1 - 2
      let box_y2_p2 = box_y2 + 2

      if (req.labelCollision && placed_n > 0) {
        let min_x2 = box_x1 + font_size*0.58 + 12
        let min_x2_p4 = min_x2 + 4
        let pre_collides = false
        if (!collision_grid) {
          for (let b = 0; b < placed_n; b++) {
            if (box_x1 < placed_x2[b] + 4 && min_x2 > placed_x1[b] - 4 && box_y1 < placed_y2[b] + 2 && box_y2 > placed_y1[b] - 2) {
              pre_collides = true
              break
            }
          }
        } else {
          let gx_m1 = Math.floor(box_x1_m4*inv_cell_w)
          let gx_m2 = Math.floor(min_x2_p4*inv_cell_w)
          let gy_m1 = Math.floor(box_y1_m2*inv_cell_h)
          let gy_m2 = Math.floor(box_y2_p2*inv_cell_h)
          for (let gx = gx_m1; gx <= gx_m2 && !pre_collides; gx++) {
            for (let gy = gy_m1; gy <= gy_m2 && !pre_collides; gy++) {
              let cell_boxes = collision_grid.get(((gx + 512) << 12) | ((gy + 512) & 0xFFF))
              if (!cell_boxes)
                continue
              for (let b = 0; b < cell_boxes.length; b++) {
                let bi = cell_boxes[b]
                if (box_x1 < placed_x2[bi] + 4 && min_x2 > placed_x1[bi] - 4 && box_y1 < placed_y2[bi] + 2 && box_y2 > placed_y1[bi] - 2) {
                  pre_collides = true
                  break
                }
              }
            }
          }
        }
        if (pre_collides)
          continue
      }

      let full_name = decodeColumnarUtf8String(slice.name_buf, n_offs, s_idx)
      let other_list = prefer_least_diacritics ? getColumnarOtherNames(slice, s_idx) : undefined
      let short_name: string
      let is_clean_direct = Boolean(
        (!prefer_least_diacritics || !other_list) &&
        full_name.length > 0 &&
        full_name.charCodeAt(0) > 32 &&
        full_name.charCodeAt(full_name.length - 1) > 32 &&
        full_name !== '0' &&
        full_name !== 'Unknown' &&
        full_name !== 'Settlement' &&
        !full_name.includes(';') &&
        !full_name.includes('(') &&
        !full_name.includes('[') &&
        !full_name.includes('?') &&
        !full_name.includes('\uFFFD') &&
        !full_name.includes('\u00EF\u00BF\u00BD') &&
        !full_name.startsWith('-') &&
        !full_name.startsWith('.') &&
        !full_name.startsWith(',') &&
        !full_name.startsWith('_')
      )
      if (is_clean_direct)
        short_name = full_name
      else
        short_name = pickBestCityDisplayName(full_name, other_list ?? getColumnarOtherNames(slice, s_idx), req.displayOptions)
      if (!short_name || short_name.trim().length === 0)
        continue

      let text_w = short_name.length*(font_size*0.58) + 12
      let box_x2 = box_x1 + text_w

      if (req.labelCollision && placed_n > 0) {
        let collides = false
        if (!collision_grid) {
          for (let b = 0; b < placed_n; b++) {
            if (box_x1 < placed_x2[b] + 4 && box_x2 > placed_x1[b] - 4 && box_y1 < placed_y2[b] + 2 && box_y2 > placed_y1[b] - 2) {
              collides = true
              break
            }
          }
        } else {
          let gx1 = Math.floor(box_x1_m4*inv_cell_w)
          let gx2 = Math.floor((box_x2 + 4)*inv_cell_w)
          let gy1 = Math.floor(box_y1_m2*inv_cell_h)
          let gy2 = Math.floor(box_y2_p2*inv_cell_h)
          for (let gx = gx1; gx <= gx2 && !collides; gx++) {
            for (let gy = gy1; gy <= gy2 && !collides; gy++) {
              let cell_boxes = collision_grid.get(((gx + 512) << 12) | ((gy + 512) & 0xFFF))
              if (!cell_boxes)
                continue
              for (let b = 0; b < cell_boxes.length; b++) {
                let bi = cell_boxes[b]
                if (box_x1 < placed_x2[bi] + 4 && box_x2 > placed_x1[bi] - 4 && box_y1 < placed_y2[bi] + 2 && box_y2 > placed_y1[bi] - 2) {
                  collides = true
                  break
                }
              }
            }
          }
        }
        if (collides)
          continue
      }

      let box_idx = placed_n
      placed_x1[box_idx] = box_x1
      placed_y1[box_idx] = box_y1
      placed_x2[box_idx] = box_x2
      placed_y2[box_idx] = box_y2
      placed_n++

      if (collision_grid) {
        let gx1 = Math.floor(box_x1_m4*inv_cell_w)
        let gx2 = Math.floor((box_x2 + 4)*inv_cell_w)
        let gy1 = Math.floor(box_y1_m2*inv_cell_h)
        let gy2 = Math.floor(box_y2_p2*inv_cell_h)
        for (let gx = gx1; gx <= gx2; gx++) {
          for (let gy = gy1; gy <= gy2; gy++) {
            let cell_key = ((gx + 512) << 12) | ((gy + 512) & 0xFFF)
            let bucket = collision_grid.get(cell_key)
            if (!bucket) {
              bucket = []
              collision_grid.set(cell_key, bucket)
            }
            bucket.push(box_idx)
          }
        }
      } else if (placed_n >= 96 && placed_n < effective_max_labels) {
        collision_grid = new Map()
        for (let p = 0; p < placed_n; p++) {
          let gx1 = Math.floor((placed_x1[p] - 4)*inv_cell_w)
          let gx2 = Math.floor((placed_x2[p] + 4)*inv_cell_w)
          let gy1 = Math.floor((placed_y1[p] - 2)*inv_cell_h)
          let gy2 = Math.floor((placed_y2[p] + 2)*inv_cell_h)
          for (let gx = gx1; gx <= gx2; gx++) {
            for (let gy = gy1; gy <= gy2; gy++) {
              let cell_key = ((gx + 512) << 12) | ((gy + 512) & 0xFFF)
              let bucket = collision_grid.get(cell_key)
              if (!bucket) {
                bucket = []
                collision_grid.set(cell_key, bucket)
              }
              bucket.push(p)
            }
          }
        }
      }

      if (!prefer_least_diacritics)
        other_list = getColumnarOtherNames(slice, s_idx)
      let cid = slice.country_ids[s_idx]
      let raw_cap_c = reconciled.cap_color_by_idx.get(s_idx)
      placed_labels.push({
        capitalColor: parseHexColorToRgba(raw_cap_c),
        capitalOf: reconciled.cap_name_by_idx.get(s_idx),
        capitalStateId: reconciled.cap_state_id_by_idx.get(s_idx),
        country: (cid !== 65535 && cid < slice.country_dict.length) ? slice.country_dict[cid] : undefined,
        isCapital: is_c,
        key: decodeColumnarUtf8String(slice.key_buf, k_offs, s_idx),
        name: full_name,
        other_names: other_list,
        pixelRadius: rad,
        population: pop,
        position: [px, py, 0],
        projection,
        rawCoords: [c_lon, c_lat],
        shortName: short_name,
      })

      if (placed_labels.length >= effective_max_labels)
        break
    }

    placed_labels.sort((arg0_a, arg1_b) => (arg0_a.population || 0) - (arg1_b.population || 0))
  }

  let selected_city_point: WorkerProcessedPoint | null = null
  if (req.selectedCityKey) {
    let target_k = req.selectedCityKey
    let found_s_idx = -1
    for (let i = 0; i < slice.count; i++) {
      if (decodeColumnarUtf8String(slice.key_buf, k_offs, i) === target_k) {
        found_s_idx = i
        break
      }
    }
    if (found_s_idx !== -1) {
      let c_lat = coords[found_s_idx*2]
      let c_lon = coords[found_s_idx*2 + 1]
      let px = c_lon
      let py = c_lat
      if (projection === 'EqualEarth') {
        let pr = projectEqualEarth(c_lon, c_lat)
        px = pr[0]
        py = pr[1]
      }
      let pop = pops[found_s_idx]
      let rad = calcRadius(pop)
      let sel_p = slice_to_sel_pos[found_s_idx]
      let col: [number, number, number, number] = sel_p !== -1
        ? [bin_fill_colors[sel_p*4], bin_fill_colors[sel_p*4 + 1], bin_fill_colors[sel_p*4 + 2], 220]
        : [255, 255, 255, 220]
      let raw_cap_c = reconciled.cap_color_by_idx.get(found_s_idx)
      let cid = slice.country_ids[found_s_idx]
      let rid = slice.region_ids[found_s_idx]
      let nm = decodeColumnarUtf8String(slice.name_buf, n_offs, found_s_idx)
      let sel_other_names = getColumnarOtherNames(slice, found_s_idx)
      selected_city_point = {
        capitalColor: parseHexColorToRgba(raw_cap_c),
        capitalOf: reconciled.cap_name_by_idx.get(found_s_idx),
        capitalStateId: reconciled.cap_state_id_by_idx.get(found_s_idx),
        color: col,
        coords: [c_lat, c_lon],
        country: (cid !== 65535 && cid < slice.country_dict.length) ? slice.country_dict[cid] : undefined,
        growthRate: growth[found_s_idx],
        isCapital: reconciled.is_capital[found_s_idx] === 1,
        key: target_k,
        name: nm,
        other_names: sel_other_names,
        pixelRadius: rad,
        population: pop,
        position: [px, py, 0],
        projection,
        rawCapitalColor: raw_cap_c,
        rawCoords: [c_lon, c_lat],
        region: (rid !== 65535 && rid < slice.region_dict.length) ? slice.region_dict[rid] : undefined,
        shortName: pickBestCityDisplayName(nm, sel_other_names, req.displayOptions),
      }
    }
  }

  //Return statement
  return {
    binaryAttributes: {
      fillColors: bin_fill_colors,
      length: p_len,
      lineColors: bin_line_colors,
      positions: bin_positions,
      radii: bin_radii,
    },
    labels: placed_labels,
    labelsChanged: true,
    pickTable: pick_table,
    points: processed_points,
    pointsChanged: true,
    selectedCityPoint: selected_city_point,
    totalCount: p_len,
    transfers,
    visibleCount: sel.on_screen_count,
  }
}
