import type { StadesterDisplayOptions } from '../geopng/types.ts'
import type { ColumnarCapitalReconciliationResult } from './stadester_columnar_reconcile.ts'
import {
  getGrowthRgbaU32Luts,
  getOptionalPaletteLut,
  getPopRgb,
  resolveRegionColorRgb,
  writeGrowthRgba,
} from './stadester_colours.ts'
import { placeColumnarViewportLabels } from './stadester_label_placer.ts'
import {
  acquireSelPosStamp,
  ensureCachedEqualEarthXY,
  getSliceRenderCache,
  radixSortIndicesByPopAsc,
} from './stadester_layout_accel.ts'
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

export interface ColumnarLayoutRequest {
  bleedScale?: number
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

export interface ColumnarLayoutRunOptions {
  allVisibleSelected?: boolean
  cachedTotalCount?: number
  cachedVisibleCount?: number
  omitPickBase?: boolean
  pickBaseGen?: number
  reuseRawSelectedIdxs?: Uint32Array | null
  reuseSelPosGen?: Uint32Array | null
  reuseSelPosGenVal?: number
  skipPointsPack?: boolean
}


/**
 * Copies a `StadesterColumnarSlice`'s static pick metadata into transferable buffers for main-thread tooltip picking.
 *
 * @param {StadesterColumnarSlice} arg0_slice
 *
 * @returns {{ pickBase: WorkerPickBase; transfers: Transferable[] }}
 */
export function buildTransferablePickBase (
  arg0_slice: StadesterColumnarSlice
): { pickBase: WorkerPickBase; transfers: Transferable[] } {
  let slice = arg0_slice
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
  return {
    pickBase: {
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
    },
    transfers: [
      base_coords.buffer,
      base_cids.buffer,
      base_growth.buffer,
      base_kbuf.buffer,
      base_koffs.buffer,
      base_nbuf.buffer,
      base_noffs.buffer,
      base_pops.buffer,
      base_rids.buffer,
    ],
  }
}


/**
 * Computes pixel bubble radius from population without allocating a closure per layout call.
 *
 * @returns {number}
 */
function calcBubblePixelRadius (
  arg0_pop: number,
  arg1_is_unit_contrast: boolean,
  arg2_half_contrast: number,
  arg3_min_radius: number,
  arg4_max_radius: number,
  arg5_rad_mul: number,
  arg6_zoom_factor: number
): number {
  let ratio = arg0_pop > 0 ? arg0_pop*(1/100000) : 0
  let scaled_pow = arg1_is_unit_contrast ? Math.sqrt(ratio) : Math.pow(ratio, arg2_half_contrast)
  let raw_rad = (arg3_min_radius + scaled_pow*arg5_rad_mul)*arg6_zoom_factor
  return raw_rad < arg3_min_radius ? arg3_min_radius : (raw_rad > arg4_max_radius ? arg4_max_radius : raw_rad)
}


/**
 * Resolves the highlighted `selectedCityKey` into a `WorkerProcessedPoint` for tooltip/selection ring display.
 *
 * @param {StadesterColumnarSlice} arg0_slice
 * @param {ColumnarCapitalReconciliationResult} arg1_reconciled
 * @param {ColumnarLayoutRequest} arg2_req
 * @param {(arg0_hex?: string, arg1_alpha?: number) => [number, number, number, number] | undefined} arg3_parse_rgba
 * @param {(arg0_pop: number) => number} arg4_calc_radius
 * @param {Uint8Array | null} arg5_bin_fill_colors
 * @param {Uint32Array | null} arg6_sel_gen_arr
 * @param {number} arg7_sel_gen_val
 * @param {Int32Array | null} arg8_sel_val_arr
 *
 * @returns {WorkerProcessedPoint | null}
 */
function resolveSelectedCityPoint (
  arg0_slice: StadesterColumnarSlice,
  arg1_reconciled: ColumnarCapitalReconciliationResult,
  arg2_req: ColumnarLayoutRequest,
  arg3_parse_rgba: (arg0_hex?: string, arg1_alpha?: number) => [number, number, number, number] | undefined,
  arg4_rad_cfg: { half_contrast: number; is_unit_contrast: boolean; max_radius: number; min_radius: number; rad_mul: number; zoom_factor: number },
  arg5_bin_fill_colors: Uint8Array | null,
  arg6_sel_gen_arr: Uint32Array | null,
  arg7_sel_gen_val: number,
  arg8_sel_val_arr: Int32Array | null
): WorkerProcessedPoint | null {
  //Convert from parameters
  let bin_fill_colors = arg5_bin_fill_colors
  let parseHexColorToRgba = arg3_parse_rgba
  let rad_cfg = arg4_rad_cfg
  let reconciled = arg1_reconciled
  let req = arg2_req
  let sel_gen_arr = arg6_sel_gen_arr
  let sel_gen_val = arg7_sel_gen_val
  let sel_val_arr = arg8_sel_val_arr
  let slice = arg0_slice

  //Guard clauses
  if (!req.selectedCityKey)
    return null

  //Function body
  let target_k = req.selectedCityKey
  let k_offs = slice.key_offsets
  let n_offs = slice.name_offsets
  let found_s_idx = -1
  for (let i = 0; i < slice.count; i++) {
    if (decodeColumnarUtf8String(slice.key_buf, k_offs, i) === target_k) {
      found_s_idx = i
      break
    }
  }
  if (found_s_idx === -1)
    return null

  let coords = slice.coords
  let c_lat = coords[found_s_idx*2]
  let c_lon = coords[found_s_idx*2 + 1]
  let px = c_lon
  let py = c_lat
  if (req.projection === 'EqualEarth') {
    let ee_arr = ensureCachedEqualEarthXY(getSliceRenderCache(slice, req.displayOptions), coords, found_s_idx)
    px = ee_arr[found_s_idx*2]
    py = ee_arr[found_s_idx*2 + 1]
  }
  let pop = slice.pops[found_s_idx]
  let rad = calcBubblePixelRadius(pop, rad_cfg.is_unit_contrast, rad_cfg.half_contrast, rad_cfg.min_radius, rad_cfg.max_radius, rad_cfg.rad_mul, rad_cfg.zoom_factor)
  let sel_p = (bin_fill_colors && sel_gen_arr && sel_val_arr && sel_gen_arr[found_s_idx] === sel_gen_val)
    ? sel_val_arr[found_s_idx]
    : -1
  let col: [number, number, number, number] = sel_p !== -1 && bin_fill_colors
    ? [bin_fill_colors[sel_p*4], bin_fill_colors[sel_p*4 + 1], bin_fill_colors[sel_p*4 + 2], 220]
    : [255, 255, 255, 220]
  let raw_cap_c = reconciled.cap_color_by_idx.get(found_s_idx)
  let cid = slice.country_ids[found_s_idx]
  let rid = slice.region_ids[found_s_idx]
  let nm = decodeColumnarUtf8String(slice.name_buf, n_offs, found_s_idx)
  let sel_other_names = getColumnarOtherNames(slice, found_s_idx)

  //Return statement
  return {
    capitalColor: parseHexColorToRgba(raw_cap_c),
    capitalOf: reconciled.cap_name_by_idx.get(found_s_idx),
    capitalStateId: reconciled.cap_state_id_by_idx.get(found_s_idx),
    color: col,
    coords: [c_lat, c_lon],
    country: (cid !== 65535 && cid < slice.country_dict.length) ? slice.country_dict[cid] : undefined,
    growthRate: slice.growth[found_s_idx],
    isCapital: reconciled.is_capital[found_s_idx] === 1,
    key: target_k,
    name: nm,
    other_names: sel_other_names,
    pixelRadius: rad,
    population: pop,
    position: [px, py, 0],
    projection: req.projection,
    rawCapitalColor: raw_cap_c,
    rawCoords: [c_lon, c_lat],
    region: (rid !== 65535 && rid < slice.region_dict.length) ? slice.region_dict[rid] : undefined,
    shortName: pickBestCityDisplayName(nm, sel_other_names, req.displayOptions),
  }
}


/**
 * Executes screenspace point selection, zero-allocation styling into transferable GPU buffers,
 * sparse/columnar pick table assembly, and k-way spatially pruned label placement directly from columnar arrays.
 * Supports `skipPointsPack: true` to persist unchanged GPU point buffers across pure pans/label updates.
 *
 * @param {StadesterColumnarSlice} arg0_slice
 * @param {ColumnarCapitalReconciliationResult} arg1_reconciled
 * @param {ColumnarSpatialGrid} arg2_grid
 * @param {ColumnarLayoutRequest} arg3_req
 * @param {(arg0_hex?: string, arg1_alpha?: number) => [number, number, number, number] | undefined} arg4_parse_rgba
 * @param {{ current_year: number }} arg5_state
 * @param {ColumnarLayoutRunOptions} [arg6_options]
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
  arg6_options?: ColumnarLayoutRunOptions
): ColumnarLayoutOutput {
  //Convert from parameters
  let grid = arg2_grid
  let layout_opts = arg6_options
  let parseHexColorToRgba = arg4_parse_rgba
  let reconciled = arg1_reconciled
  let req = arg3_req
  let slice = arg0_slice

  //Declare local instance variables
  let contrast = req.largeCityContrast
  let coords = slice.coords
  let fill_alpha = Math.round(255*req.opacity)
  let growth = slice.growth
  let half_contrast = 0.5*contrast
  let inv_100k = 1/100000
  let is_cartesian = (req.projection === 'EqualEarth' || req.projection === 'Equirectangular')
  let is_equal_earth = req.projection === 'EqualEarth'
  let is_globe = (req.projection === 'Globe')
  let is_unit_contrast = contrast === 1.0
  let max_radius = req.isMobile ? 32.0 : 65.0
  let mobile_scale = req.isMobile ? 0.70 : 1.0
  let pops = slice.pops
  let projection = req.projection
  let rad_mul = 3.6*req.bubbleSize*mobile_scale
  let stroke_alpha = Math.min(255, Math.round(255*Math.min(1.0, req.opacity*1.25)))
  let view_state = req.viewState
  let zoom = view_state?.zoom ?? (is_globe ? 3 : 1.2)
  let zoom_factor = Math.max(1.0, Math.min(1.8, 1.0 + (is_cartesian ? (zoom - 2.8)*0.12 : (is_globe ? (zoom - 3.0)*0.08 : (zoom - 1.2)*0.08))))
  let min_radius = (req.isMobile ? 2.0 : 3.25)*req.bubbleSize*Math.min(1.4, zoom_factor)

  //Fast path: GPU point buffers unchanged (pure pan within covered/global slice) -> label placement ONLY!
  if (layout_opts?.skipPointsPack) {
    let cached_total = layout_opts.cachedTotalCount ?? slice.count
    let cached_visible = layout_opts.cachedVisibleCount ?? cached_total
    let placed_labels = placeColumnarViewportLabels(slice, reconciled, grid, req, parseHexColorToRgba, {
      all_visible_selected: Boolean(layout_opts.allVisibleSelected),
      current_year: arg5_state.current_year,
      half_contrast,
      is_two_desc_runs: Boolean(layout_opts.reuseRawSelectedIdxs),
      is_unit_contrast,
      max_radius,
      min_radius,
      p_len: cached_total,
      rad_mul,
      raw_selected_idxs: layout_opts.reuseRawSelectedIdxs ?? null,
      sel_pos_gen: layout_opts.reuseSelPosGen ?? null,
      sel_pos_gen_val: layout_opts.reuseSelPosGenVal ?? 0,
      selected_idxs: null,
      zoom,
      zoom_factor,
    })
    let selected_city_point = req.selectedCityKey
      ? resolveSelectedCityPoint(slice, reconciled, req, parseHexColorToRgba, { half_contrast, is_unit_contrast, max_radius, min_radius, rad_mul, zoom_factor }, null, null, 0, null)
      : null

    //Return statement
    return {
      labels: placed_labels,
      labelsChanged: true,
      pointsChanged: false,
      selectedCityPoint: selected_city_point,
      totalCount: cached_total,
      transfers: [],
      visibleCount: cached_visible,
    }
  }

  //Function body
  let sel = selectColumnarScreenspaceIndices(slice, reconciled.is_capital, req, grid)
  let raw_selected_idxs = sel.selected_idxs
  let selected_idxs = raw_selected_idxs
  let p_len = selected_idxs.length
  let cap_arr = reconciled.is_capital

  //Painter's order: ascending by population (equivalent to ascending pixelRadius since calcRadius is monotonic in pop)
  let cap_run_end = 0
  let did_merge_own_buf = false
  let non_run_start = 0
  let is_two_desc_runs = false
  if (sel.is_two_desc_runs === true) {
    is_two_desc_runs = true
    cap_run_end = sel.cap_run_end ?? 0
    non_run_start = cap_run_end
  } else if (sel.is_two_desc_runs === false) {
    is_two_desc_runs = false
  } else {
    is_two_desc_runs = true
    for (; cap_run_end < p_len && cap_arr[selected_idxs[cap_run_end]] === 1;)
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
  }

  if (is_two_desc_runs && p_len > 1) {
    let merged_order = new Uint32Array(p_len)
    if (cap_run_end === 0) {
      for (let i = 0; i < p_len; i++)
        merged_order[i] = selected_idxs[p_len - 1 - i]
    } else {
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
    }
    selected_idxs = merged_order
    did_merge_own_buf = true
  } else if (p_len > 1024) {
    //O(N) 3-pass IEEE-754 Float32 ascending radix sort (eliminates 40-60ms JS sort on spatial-grid "All" slices!)
    selected_idxs = radixSortIndicesByPopAsc(selected_idxs, pops)
    did_merge_own_buf = true
  } else if (p_len > 1) {
    selected_idxs.sort((arg0_a, arg1_b) => (pops[arg0_a] || 0) - (pops[arg1_b] || 0))
  }

  let has_labels = Boolean(req.showLabels && p_len > 0)
  let render_cache = getSliceRenderCache(slice, req.displayOptions)

  //Precompute region/palette LUTs once per layout call (zero tuple allocs inside main point loop)
  let is_growth_mode = req.colorMode === 'growth'
  let growth_u32_luts = is_growth_mode ? getGrowthRgbaU32Luts(req.growthPalette, fill_alpha, stroke_alpha) : null
  let growth_lut = is_growth_mode && !growth_u32_luts && req.growthPalette !== 'Rainbow'
    ? getOptionalPaletteLut(req.growthPalette)
    : null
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

  //O(1) generation-stamped selected-index map: skip completely when label placement sweeps raw_selected_idxs linearly!
  let all_slice_selected = Boolean(p_len === slice.count)
  let labels_need_sel_pos = Boolean(has_labels && !all_slice_selected && (!req.heuristicCulling || !is_two_desc_runs))
  let need_sel_pos = Boolean(labels_need_sel_pos || req.selectedCityKey)
  let sel_stamp = need_sel_pos ? acquireSelPosStamp(slice.count) : null
  let sel_gen_arr = sel_stamp ? sel_stamp.gen_arr : null
  let sel_gen_val = sel_stamp ? sel_stamp.gen : 0
  let sel_val_arr = sel_stamp ? sel_stamp.val_arr : null

  let slice_indices = req.includePointsArray ? null : (did_merge_own_buf ? selected_idxs : new Uint32Array(selected_idxs))
  let pt_is_caps = req.includePointsArray ? null : new Uint8Array(p_len)
  let pt_cap_sids = req.includePointsArray ? null : new Int32Array(p_len)
  if (pt_cap_sids)
    pt_cap_sids.fill(-1)
  let cap_color_by_pick: Record<number, string> = {}
  let cap_of_by_pick: Record<number, string> = {}
  let is_growth_fast = Boolean(is_growth_mode && growth_u32_luts && !processed_points)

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

    if (is_equal_earth) {
      for (let i = 0; i < p_len; i++) {
        let s_idx = selected_idxs[i]
        if (sel_gen_arr && sel_val_arr) {
          sel_gen_arr[s_idx] = sel_gen_val
          sel_val_arr[s_idx] = i
        }
        let ee_arr = ensureCachedEqualEarthXY(render_cache, coords, s_idx)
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

        bin_positions[i*3] = ee_arr[s_idx*2]
        bin_positions[i*3 + 1] = ee_arr[s_idx*2 + 1]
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
        if (sel_gen_arr && sel_val_arr) {
          sel_gen_arr[s_idx] = sel_gen_val
          sel_val_arr[s_idx] = i
        }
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

        bin_positions[i*3] = coords[s_idx*2 + 1]
        bin_positions[i*3 + 1] = coords[s_idx*2]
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
    }
  } else {
    for (let i = 0; i < p_len; i++) {
      let s_idx = selected_idxs[i]
      if (sel_gen_arr && sel_val_arr) {
        sel_gen_arr[s_idx] = sel_gen_val
        sel_val_arr[s_idx] = i
      }

      let c_lat = coords[s_idx*2]
      let c_lon = coords[s_idx*2 + 1]
      let pop = pops[s_idx]
      let px = c_lon
      let py = c_lat
      if (is_equal_earth) {
        let ee_arr = ensureCachedEqualEarthXY(render_cache, coords, s_idx)
        px = ee_arr[s_idx*2]
        py = ee_arr[s_idx*2 + 1]
      }

      let rad = calcBubblePixelRadius(pop, is_unit_contrast, half_contrast, min_radius, max_radius, rad_mul, zoom_factor)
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
      let pb = buildTransferablePickBase(slice)
      pick_base = pb.pickBase
      for (let i = 0; i < pb.transfers.length; i++)
        transfers.push(pb.transfers[i])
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

  let placed_labels = has_labels
    ? placeColumnarViewportLabels(slice, reconciled, grid, req, parseHexColorToRgba, {
      all_visible_selected: all_slice_selected,
      current_year: arg5_state.current_year,
      half_contrast,
      is_two_desc_runs,
      is_unit_contrast,
      max_radius,
      min_radius,
      p_len,
      rad_mul,
      raw_selected_idxs,
      sel_pos_gen: sel_gen_arr,
      sel_pos_gen_val: sel_gen_val,
      selected_idxs,
      zoom,
      zoom_factor,
    })
    : []

  let selected_city_point = req.selectedCityKey
    ? resolveSelectedCityPoint(
      slice, reconciled, req, parseHexColorToRgba, { half_contrast, is_unit_contrast, max_radius, min_radius, rad_mul, zoom_factor }, bin_fill_colors, sel_gen_arr, sel_gen_val, sel_val_arr
    )
    : null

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
