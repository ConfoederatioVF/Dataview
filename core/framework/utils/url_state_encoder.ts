/**
 * Compact numeric-ID and UF timestamp URL encoder for Confoederatio Dataview.
 *
 * Produces short, machine-readable Google Maps-style share URLs
 * (`/@lat,lng,zoomz?t=<uf_ts>&l=<id>&s=<id>&b=<id>`) using permanent IDs from
 * `common/url/url_ids.json5`, gracefully falling back to string tokens only for
 * unregistered draft layers/options.
 *
 * @module core/framework/utils/url_state_encoder
 */

import {
  DEFAULT_HISTORICAL_BORDERS_CONFIG,
  DEFAULT_OVERLAY_GRAPH_APPEARANCE,
  DEFAULT_OVERLAY_GRAPH_CONFIG,
  DEFAULT_STADESTER_LABEL_GUARANTEED_TOP_N,
  DEFAULT_UNIFIED_TIERS,
  normaliseBorderDatasetId,
  normaliseOverlayGraphRegionPreset,
  type CircleOverlayConfig,
  type HeightmapConfig,
  type HistoricalBordersConfig,
  type OverlayGraphConfig,
  type StadesterConfig,
} from '../geopng/types.ts'
import {
  areCssColoursEqual,
  encodeColourUrlToken,
} from './colour_utils.ts'
import {
  resolveSelectorOptionKeyToId,
  resolveUrlKeyToId,
  type UrlIdNamespace,
} from './url_id_registry.ts'
import {
  ANALYTICAL_BIT_CIRCLE,
  ANALYTICAL_BIT_COUNTRY,
  ANALYTICAL_BIT_OVERLAY_GRAPH,
  ANALYTICAL_BIT_SPIKE,
  DEFAULT_PERCENTILE_LIST,
  DEFAULT_UF_TIMESTAMP_1950,
  VALID_DOWNSAMPLE_METHODS,
  encodeQueryToken,
  encodeQueryValue,
  formatCompactNumber,
  formatUrlUfTimestamp,
  isDateLockedToNow,
  normaliseAngle,
  normaliseLongitude,
  normaliseNumberListString,
  type ParsedUrlState,
  type ShareUrlDefaultsContext,
  type ShareUrlSnapshot,
  type UrlVisualisationOverride,
} from './url_state_codec.ts'


/**
 * Encodes a live key as its permanent numeric ID if registered, falling back safely to its encoded string token.
 *
 * @param {UrlIdNamespace} arg0_namespace
 * @param {string} arg1_key
 * @param {boolean} [arg2_warn_if_missing=false]
 *
 * @returns {string}
 */
function encodeIdOrFallback (
  arg0_namespace: UrlIdNamespace,
  arg1_key: string,
  arg2_warn_if_missing: boolean = false
): string {
  //Convert from parameters
  let key = arg1_key
  let namespace = arg0_namespace
  let warn_if_missing = Boolean(arg2_warn_if_missing)

  //Declare local instance variables
  let id = resolveUrlKeyToId(namespace, key, warn_if_missing)

  //Return statement
  return (id !== undefined) ? String(id) : encodeQueryToken(key)
}


/**
 * Builds a deterministic canonical numeric-ID + UF-timestamp preview path from a parsed state
 * (used by the server OG renderer and preview hash index so numeric and legacy URLs share one cache entry).
 *
 * @param {ParsedUrlState} arg0_parsed
 *
 * @returns {string}
 */
export function buildCanonicalCapturePath (arg0_parsed: ParsedUrlState): string {
  //Convert from parameters
  let parsed = arg0_parsed

  //Declare local instance variables
  let lat = parsed.camera?.lat !== undefined ? parsed.camera.lat : 20
  let lng = parsed.camera?.lng !== undefined ? parsed.camera.lng : 0
  let params_array: string[] = []
  let proj = parsed.projection || 'Mercator'
  let default_zoom = (proj === 'Globe') ? 3 : ((proj === 'EqualEarth' || proj === 'Equirectangular') ? 2.8 : 0.95)
  let zoom = parsed.camera?.zoom !== undefined ? parsed.camera.zoom : default_zoom
  let path_segment = `/@${formatCompactNumber(lat, 4)},${formatCompactNumber(lng, 4)},${formatCompactNumber(zoom, 2)}z`

  //Function body
  if (parsed.camera?.pitch !== undefined && Math.abs(parsed.camera.pitch) >= 0.5)
    path_segment += `,${formatCompactNumber(Math.abs(parsed.camera.pitch), 1)}p`
  if (parsed.camera?.bearing !== undefined && Math.abs(normaliseAngle(parsed.camera.bearing)) >= 0.5)
    path_segment += `,${formatCompactNumber(normaliseAngle(parsed.camera.bearing), 1)}b`

  //1. UF Timestamp (`t=<uf_ts>` or `t=now`)
  if (parsed.isNow) {
    params_array.push('t=now')
  } else if (parsed.ufTimestamp !== undefined && Number.isFinite(parsed.ufTimestamp)) {
    params_array.push(`t=${Math.trunc(parsed.ufTimestamp)}`)
  } else if (parsed.dateObj) {
    params_array.push(`t=${formatUrlUfTimestamp(parsed.dateObj, false)}`)
  } else if (parsed.timelineYear !== undefined) {
    params_array.push(`t=${formatUrlUfTimestamp(parsed.timelineYear, true)}`)
  } else {
    params_array.push(`t=${DEFAULT_UF_TIMESTAMP_1950}`)
  }

  //2. Projection (omit protocol-v1 baseline `0` = Mercator)
  let proj_id = resolveUrlKeyToId('projections', proj)
  if (proj_id !== undefined && proj_id !== 0)
    params_array.push(`p=${proj_id}`)
  else if (proj_id === undefined && proj !== 'Mercator')
    params_array.push(`p=${encodeQueryValue(proj)}`)

  //3. Active primary layer (permanent numeric ID)
  if (parsed.activeLayerId)
    params_array.push(`l=${encodeIdOrFallback('layers', parsed.activeLayerId, false)}`)

  //4. Variable selectors (numeric selector keys + numeric option IDs)
  if (parsed.activeVariableSelectors) {
    let sel_parts = serialiseVariableSelectors(parsed.activeVariableSelectors)
    if (sel_parts.length > 0)
      params_array.push(`v=${sel_parts.join('~')}`)
  }

  if (parsed.syncMonthWithTimeline === false)
    params_array.push('sm=0')
  if (parsed.landSurfaceMode) {
    let lm_id = resolveUrlKeyToId('render_modes', parsed.landSurfaceMode)
    if (lm_id !== undefined && lm_id !== 0)
      params_array.push(`lm=${lm_id}`)
  }
  if (parsed.isolatedCategoryIds && parsed.isolatedCategoryIds.length > 0)
    params_array.push(`iso=${parsed.isolatedCategoryIds.map((arg0_n) => Math.trunc(arg0_n)).join(',')}`)
  if (parsed.excludedCategoryIds && parsed.excludedCategoryIds.length > 0)
    params_array.push(`exc=${parsed.excludedCategoryIds.map((arg0_n) => Math.trunc(arg0_n)).join(',')}`)

  if (parsed.rsna) {
    let rp: string[] = []
    if (parsed.rsna.bucket)
      rp.push(`b:${encodeIdOrFallback('rsna_buckets', parsed.rsna.bucket)}`)
    if (parsed.rsna.indicator)
      rp.push(`i:${encodeQueryToken(parsed.rsna.indicator)}`)
    if (parsed.rsna.source)
      rp.push(`s:${encodeIdOrFallback('rsna_sources', parsed.rsna.source)}`)
    if (parsed.rsna.granularity)
      rp.push(`g:${encodeIdOrFallback('rsna_granularities', parsed.rsna.granularity)}`)
    if (parsed.rsna.windowYears !== undefined)
      rp.push(`w:${Math.trunc(parsed.rsna.windowYears)}`)
    if (rp.length > 0)
      params_array.push(`r=${rp.join('~')}`)
  }

  //5. Stadestér cities overlay (`s=<id>` & `so=...`)
  if (parsed.stadester) {
    if (parsed.stadester.enabled === false) {
      params_array.push('s=0')
    } else if (parsed.stadester.dataset) {
      params_array.push(`s=${encodeIdOrFallback('stadester_datasets', parsed.stadester.dataset)}`)
    }
    if (parsed.stadester.enabled !== false) {
      let so_parts = serialiseStadesterOverrides(parsed.stadester)
      if (so_parts.length > 0)
        params_array.push(`so=${so_parts.join('~')}`)
    }
  }

  //6. Atlas borders overlay (`b=<id>` & `bo=...`)
  if (parsed.borders) {
    if (parsed.borders.enabled === false) {
      params_array.push('b=0')
    } else if (parsed.borders.dataset) {
      let norm_ds = normaliseBorderDatasetId(parsed.borders.dataset, 'defacto_borders')
      params_array.push(`b=${encodeIdOrFallback('border_datasets', norm_ds)}`)
    }
    if (parsed.borders.enabled !== false) {
      let bo_parts = serialiseBorderOverrides(parsed.borders)
      if (bo_parts.length > 0)
        params_array.push(`bo=${bo_parts.join('~')}`)
    }
  }

  //7. Analytical overlays bitmask (`m=`) & detailed overrides
  let mode_mask = 0
  if (parsed.heightmap?.enabled)
    mode_mask |= ANALYTICAL_BIT_SPIKE
  if (parsed.circleOverlay?.enabled)
    mode_mask |= ANALYTICAL_BIT_CIRCLE
  if (parsed.countriesMode)
    mode_mask |= ANALYTICAL_BIT_COUNTRY
  if (parsed.overlayGraph?.enabled)
    mode_mask |= ANALYTICAL_BIT_OVERLAY_GRAPH
  if (mode_mask > 0)
    params_array.push(`m=${mode_mask}`)

  if (parsed.heightmap?.enabled) {
    let sp_parts = serialiseHeightmapOverrides(parsed.heightmap)
    if (sp_parts.length > 0)
      params_array.push(`sp=${sp_parts.join('~')}`)
  }

  if (parsed.circleOverlay?.enabled) {
    let ci_parts = serialiseCircleOverrides(parsed.circleOverlay)
    if (ci_parts.length > 0)
      params_array.push(`ci=${ci_parts.join('~')}`)
  }

  if (parsed.countriesMode && parsed.selectedCountryKeys && parsed.selectedCountryKeys.length > 0)
    params_array.push(`cs=${parsed.selectedCountryKeys.map((arg0_c) => encodeURIComponent(arg0_c)).join(',')}`)

  if (parsed.overlayGraph?.enabled) {
    let og_parts = serialiseOverlayGraphOverrides(parsed.overlayGraph)
    if (og_parts.length > 0)
      params_array.push(`og=${og_parts.join('~')}`)
  }

  //8. Visualisation overrides (`vi=`)
  if (parsed.visualisation) {
    let vi_parts = serialiseVisualisationOverrides(parsed.visualisation)
    if (vi_parts.length > 0)
      params_array.push(`vi=${vi_parts.join('~')}`)
  }

  //9. Binning (`bn=<w>x<h>:<methodId>`)
  if (parsed.binning?.enabled) {
    let bw = Math.max(60, Math.min(4320, Math.round(parsed.binning.width || 720)))
    let bh = Math.max(30, Math.min(2160, Math.round(parsed.binning.height || 360)))
    let bm_tok = encodeIdOrFallback('downsample_methods', parsed.binning.method || 'average')
    params_array.push(`bn=${bw}x${bh}:${bm_tok}`)
  }

  //10. Display settings (`dp=`)
  if (parsed.display) {
    let dp_parts: string[] = []
    if (parsed.display.basemap && parsed.display.basemap !== 'dark')
      dp_parts.push(`bm:${encodeIdOrFallback('basemaps', parsed.display.basemap)}`)
    if (parsed.display.showGraticule === false)
      dp_parts.push('grat:0')
    if (parsed.display.legendPosition && parsed.display.legendPosition !== 'top-left')
      dp_parts.push(`leg:${encodeIdOrFallback('legend_positions', parsed.display.legendPosition)}`)
    if (parsed.display.lightMode === true)
      dp_parts.push('lm:1')
    if (parsed.display.showTooltips === false)
      dp_parts.push('tip:0')
    if (parsed.display.uiVisible === false)
      dp_parts.push('ui:0')
    if (dp_parts.length > 0)
      params_array.push(`dp=${dp_parts.join('~')}`)
  }

  //Return statement
  return params_array.length > 0 ? `${path_segment}?${params_array.join('&')}` : path_segment
}


/**
 * Builds a compact, permanent numeric-ID + UF-timestamp shareable URL (`/@lat,lng,zoomz?t=...&l=...&s=...&b=...`)
 * from live application state.
 *
 * @param {ShareUrlSnapshot} arg0_snapshot
 * @param {ShareUrlDefaultsContext} [arg1_defaults]
 *
 * @returns {string}
 */
export function buildShareUrl (
  arg0_snapshot: ShareUrlSnapshot,
  arg1_defaults?: ShareUrlDefaultsContext
): string {
  //Convert from parameters
  let defaults = (arg1_defaults) ? arg1_defaults : {}
  let snap = arg0_snapshot

  //Declare local instance variables
  let b_defaults = defaults.borderDefaults || {}
  let cam = snap.camera
  let cam_lat = formatCompactNumber(Math.max(-90, Math.min(90, cam.lat)), 4)
  let cam_lng = formatCompactNumber(normaliseLongitude(cam.lng), 4)
  let cam_zoom = formatCompactNumber(Math.max(0, Math.min(18, cam.zoom)), 2)
  let l_defaults = defaults.layerDefaults || {}
  let params_array: string[] = []
  let path_segment = `/@${cam_lat},${cam_lng},${cam_zoom}z`
  let s_defaults = defaults.stadesterDefaults || {}

  //Function body
  if (cam.pitch !== undefined && Number.isFinite(cam.pitch) && Math.abs(cam.pitch) >= 0.5)
    path_segment += `,${formatCompactNumber(Math.max(0, Math.min(85, Math.abs(cam.pitch))), 1)}p`
  if (cam.bearing !== undefined && Number.isFinite(cam.bearing) && Math.abs(normaliseAngle(cam.bearing)) >= 0.5)
    path_segment += `,${formatCompactNumber(normaliseAngle(cam.bearing), 1)}b`

  //1. UF Timestamp (`t=now` when locked to GMT+0 present, else daily-snapped signed integer UF minute timestamp)
  if (snap.isNow || isDateLockedToNow(snap.timelineYear))
    params_array.push('t=now')
  else
    params_array.push(`t=${formatUrlUfTimestamp(snap.timelineYear, true)}`)

  //2. Projection (omit `0` = Mercator protocol v1 baseline)
  let proj_id = resolveUrlKeyToId('projections', snap.projection, true)
  if (proj_id !== undefined && proj_id !== 0)
    params_array.push(`p=${proj_id}`)
  else if (proj_id === undefined && snap.projection !== 'Mercator')
    params_array.push(`p=${encodeQueryValue(snap.projection)}`)

  //3. Active primary mapmode layer (always explicit numeric ID so changing startup defaults never alters old links)
  let layer_id = snap.activeLayerId || 'default_basemap'
  params_array.push(`l=${encodeIdOrFallback('layers', layer_id, true)}`)

  if (l_defaults.hasVariableSelectors && snap.activeVariableSelectors) {
    let sel_parts = serialiseVariableSelectors(snap.activeVariableSelectors)
    if (sel_parts.length > 0)
      params_array.push(`v=${sel_parts.join('~')}`)
  }

  if (l_defaults.hasSyncMonth && !snap.syncMonthWithTimeline)
    params_array.push('sm=0')

  if (layer_id === 'land_surface') {
    let def_lsm = l_defaults.defaultRenderMode || 'raster'
    if (snap.landSurfaceMode !== def_lsm)
      params_array.push(`lm=${encodeIdOrFallback('render_modes', snap.landSurfaceMode)}`)
  }

  if (snap.isolatedCategoryIds && snap.isolatedCategoryIds.length > 0)
    params_array.push(`iso=${snap.isolatedCategoryIds.filter((arg0_n) => Number.isFinite(arg0_n)).map((arg0_n) => Math.trunc(arg0_n)).join(',')}`)
  if (snap.excludedCategoryIds && snap.excludedCategoryIds.length > 0)
    params_array.push(`exc=${snap.excludedCategoryIds.filter((arg0_n) => Number.isFinite(arg0_n)).map((arg0_n) => Math.trunc(arg0_n)).join(',')}`)

  if (l_defaults.isRsna && snap.rsnaConfig) {
    let rsna_parts: string[] = []
    if (snap.rsnaConfig.bucket && snap.rsnaConfig.bucket !== (l_defaults.rsnaBucket || 'J_NATIONAL_ACCOUNTS'))
      rsna_parts.push(`b:${encodeIdOrFallback('rsna_buckets', snap.rsnaConfig.bucket)}`)
    if (snap.rsnaConfig.indicator && snap.rsnaConfig.indicator !== (l_defaults.rsnaIndicator || 'gdp_fy2000'))
      rsna_parts.push(`i:${encodeQueryToken(snap.rsnaConfig.indicator)}`)
    if (snap.rsnaConfig.source && snap.rsnaConfig.source !== (l_defaults.rsnaSource || 'harmonised'))
      rsna_parts.push(`s:${encodeIdOrFallback('rsna_sources', snap.rsnaConfig.source)}`)
    if (snap.rsnaConfig.granularity && snap.rsnaConfig.granularity !== 'active')
      rsna_parts.push(`g:${encodeIdOrFallback('rsna_granularities', snap.rsnaConfig.granularity)}`)
    if (snap.rsnaConfig.windowYears && snap.rsnaConfig.windowYears !== 5)
      rsna_parts.push(`w:${Math.trunc(snap.rsnaConfig.windowYears)}`)
    if (rsna_parts.length > 0)
      params_array.push(`r=${rsna_parts.join('~')}`)
  }

  //4. Stadestér cities overlay (`s=<id>` & `so=...`)
  if (!snap.stadesterConfig.enabled) {
    params_array.push('s=0')
  } else {
    let stad_ds = snap.stadesterConfig.dataset || 'stadester_2.0'
    params_array.push(`s=${encodeIdOrFallback('stadester_datasets', stad_ds, true)}`)

    let st_diff: Partial<StadesterConfig> = {}
    let def_cm = s_defaults.colorMode ?? 'growth'
    let def_gp = s_defaults.growthPalette ?? 'Rainbow'
    let def_pp = s_defaults.populationPalette ?? 'Plasma'
    let def_rp = s_defaults.regionPalette ?? 'Default'
    let def_filled = s_defaults.filled ?? true
    let def_halo = s_defaults.halo ?? false
    let def_op = s_defaults.opacity ?? 0.7
    let def_mp = s_defaults.minPop ?? 1000
    let def_mc = s_defaults.maxCities ?? 4000
    let def_bs = s_defaults.bubbleSize ?? 0.4
    let def_lc = s_defaults.largeCityContrast ?? 1.0
    let def_lb = s_defaults.showLabels ?? true
    let def_lbg = s_defaults.labelBackgroundColor ?? '#000000'
    let def_col = s_defaults.labelCollision ?? true
    let def_lfs = s_defaults.labelFontSize ?? 1.0
    let def_ltn = s_defaults.labelGuaranteedTopN ?? DEFAULT_STADESTER_LABEL_GUARANTEED_TOP_N
    let def_lh = s_defaults.labelHalo ?? false
    let def_lo = s_defaults.labelOpacity ?? 1.0
    let def_lp = s_defaults.labelPadding ?? true
    let def_hc = s_defaults.heuristicCulling ?? true
    let def_cap = s_defaults.showCapitals ?? true
    let def_cu = s_defaults.showCapitalUnderlines ?? false
    let def_ccm = s_defaults.capitalColorMode ?? 'state'
    let def_ccc = s_defaults.capitalConstantColor ?? '#FFDC00'

    if (snap.stadesterConfig.colorMode !== def_cm)
      st_diff.colorMode = snap.stadesterConfig.colorMode
    if (snap.stadesterConfig.growthPalette && snap.stadesterConfig.growthPalette !== def_gp)
      st_diff.growthPalette = snap.stadesterConfig.growthPalette
    if (snap.stadesterConfig.populationPalette && snap.stadesterConfig.populationPalette !== def_pp)
      st_diff.populationPalette = snap.stadesterConfig.populationPalette
    if (snap.stadesterConfig.regionPalette && snap.stadesterConfig.regionPalette !== def_rp)
      st_diff.regionPalette = snap.stadesterConfig.regionPalette
    if ((snap.stadesterConfig.filled ?? true) !== def_filled)
      st_diff.filled = snap.stadesterConfig.filled ?? true
    if (Boolean(snap.stadesterConfig.halo) !== def_halo)
      st_diff.halo = Boolean(snap.stadesterConfig.halo)
    if (snap.stadesterConfig.opacity !== undefined && Math.abs(snap.stadesterConfig.opacity - def_op) > 0.005)
      st_diff.opacity = snap.stadesterConfig.opacity
    if (Math.abs((snap.stadesterConfig.minPop ?? 0) - def_mp) > 0.5)
      st_diff.minPop = snap.stadesterConfig.minPop ?? 0
    if ((snap.stadesterConfig.maxCities ?? 4000) !== def_mc)
      st_diff.maxCities = snap.stadesterConfig.maxCities ?? 4000
    if (Math.abs((snap.stadesterConfig.bubbleSize ?? 0.4) - def_bs) > 0.005)
      st_diff.bubbleSize = snap.stadesterConfig.bubbleSize
    if (snap.stadesterConfig.largeCityContrast !== undefined && Math.abs(snap.stadesterConfig.largeCityContrast - def_lc) > 0.005)
      st_diff.largeCityContrast = snap.stadesterConfig.largeCityContrast
    if (snap.stadesterConfig.showLabels !== def_lb)
      st_diff.showLabels = snap.stadesterConfig.showLabels
    let cur_lbg_tok = encodeColourUrlToken(snap.stadesterConfig.labelBackgroundColor || '#000000')
    if (cur_lbg_tok && !areCssColoursEqual(snap.stadesterConfig.labelBackgroundColor || '#000000', def_lbg))
      st_diff.labelBackgroundColor = `#${cur_lbg_tok}`
    if (snap.stadesterConfig.labelCollision !== def_col)
      st_diff.labelCollision = snap.stadesterConfig.labelCollision
    if (snap.stadesterConfig.labelFontSize !== undefined && Math.abs(snap.stadesterConfig.labelFontSize - def_lfs) > 0.005)
      st_diff.labelFontSize = snap.stadesterConfig.labelFontSize
    if (snap.stadesterConfig.labelGuaranteedTopN !== undefined && Math.round(snap.stadesterConfig.labelGuaranteedTopN) !== Math.round(def_ltn))
      st_diff.labelGuaranteedTopN = Math.round(snap.stadesterConfig.labelGuaranteedTopN)
    if (Boolean(snap.stadesterConfig.labelHalo) !== def_lh)
      st_diff.labelHalo = Boolean(snap.stadesterConfig.labelHalo)
    if (snap.stadesterConfig.labelOpacity !== undefined && Math.abs(snap.stadesterConfig.labelOpacity - def_lo) > 0.005)
      st_diff.labelOpacity = snap.stadesterConfig.labelOpacity
    if ((snap.stadesterConfig.labelPadding ?? true) !== def_lp)
      st_diff.labelPadding = snap.stadesterConfig.labelPadding ?? true
    if (Boolean(snap.stadesterConfig.heuristicCulling ?? true) !== def_hc)
      st_diff.heuristicCulling = Boolean(snap.stadesterConfig.heuristicCulling ?? true)
    if ((snap.stadesterConfig.showCapitals ?? true) !== def_cap)
      st_diff.showCapitals = snap.stadesterConfig.showCapitals ?? true
    if (Boolean(snap.stadesterConfig.showCapitalUnderlines) !== def_cu)
      st_diff.showCapitalUnderlines = Boolean(snap.stadesterConfig.showCapitalUnderlines)
    if ((snap.stadesterConfig.capitalColorMode ?? 'state') !== def_ccm)
      st_diff.capitalColorMode = snap.stadesterConfig.capitalColorMode
    let cur_ccc_tok = encodeColourUrlToken(snap.stadesterConfig.capitalConstantColor || '#FFDC00')
    if (cur_ccc_tok && !areCssColoursEqual(snap.stadesterConfig.capitalConstantColor || '#FFDC00', def_ccc))
      st_diff.capitalConstantColor = `#${cur_ccc_tok}`
    if (Array.isArray(snap.stadesterConfig.selectedRegions) && snap.stadesterConfig.selectedRegions.length > 0)
      st_diff.selectedRegions = snap.stadesterConfig.selectedRegions
    if (Array.isArray(snap.stadesterConfig.excludedRegions) && snap.stadesterConfig.excludedRegions.length > 0)
      st_diff.excludedRegions = snap.stadesterConfig.excludedRegions

    let so_parts = serialiseStadesterOverrides(st_diff)
    if (so_parts.length > 0)
      params_array.push(`so=${so_parts.join('~')}`)
  }

  //5. Atlas borders overlay (`b=<id>` & `bo=...`)
  let b_diff: Partial<HistoricalBordersConfig> = {}
  if (snap.historicalBordersConfig.borderStrokesAboveSettlements === false)
    b_diff.borderStrokesAboveSettlements = false
  if (snap.historicalBordersConfig.overlaysEnabled === false)
    b_diff.overlaysEnabled = false
  if (snap.historicalBordersConfig.prefixedNationalLabels)
    b_diff.prefixedNationalLabels = true
  if (snap.historicalBordersConfig.showNationalLabels)
    b_diff.showNationalLabels = true
  if (snap.historicalBordersConfig.showNativeNames)
    b_diff.showNativeNames = true

  if (!snap.historicalBordersConfig.enabled) {
    params_array.push('b=0')
  } else {
    let bord_ds = normaliseBorderDatasetId(snap.historicalBordersConfig.dataset, 'defacto_borders')
    params_array.push(`b=${encodeIdOrFallback('border_datasets', bord_ds, true)}`)

    let def_sc = b_defaults.strokeColor || DEFAULT_HISTORICAL_BORDERS_CONFIG.strokeColor
    let def_sw = b_defaults.strokeWidth ?? 0.75
    let def_fo = b_defaults.fillOpacity ?? 0.1
    let def_ls = b_defaults.lineStyle ?? 'solid'

    let cur_sc_tok = encodeColourUrlToken(snap.historicalBordersConfig.strokeColor || '#ffffff')
    if (cur_sc_tok && !areCssColoursEqual(snap.historicalBordersConfig.strokeColor || '#ffffff', def_sc))
      b_diff.strokeColor = `#${cur_sc_tok}`
    if (Math.abs((snap.historicalBordersConfig.strokeWidth ?? def_sw) - def_sw) > 0.005)
      b_diff.strokeWidth = snap.historicalBordersConfig.strokeWidth
    if (Math.abs((snap.historicalBordersConfig.fillOpacity ?? def_fo) - def_fo) > 0.005)
      b_diff.fillOpacity = snap.historicalBordersConfig.fillOpacity
    if ((snap.historicalBordersConfig.lineStyle || 'solid') !== def_ls)
      b_diff.lineStyle = snap.historicalBordersConfig.lineStyle
    if (bord_ds === 'adm_unified_borders' && snap.historicalBordersConfig.unifiedTiers)
      b_diff.unifiedTiers = snap.historicalBordersConfig.unifiedTiers
  }

  let bo_parts = serialiseBorderOverrides(b_diff)
  if (bo_parts.length > 0)
    params_array.push(`bo=${bo_parts.join('~')}`)

  //6. Analytical overlays bitmask (`m=`) & detailed overrides
  let mode_mask = 0
  if (snap.heightmapConfig.enabled)
    mode_mask |= ANALYTICAL_BIT_SPIKE
  if (snap.circleOverlayConfig.enabled)
    mode_mask |= ANALYTICAL_BIT_CIRCLE
  if (snap.countriesMode)
    mode_mask |= ANALYTICAL_BIT_COUNTRY
  if (snap.overlayGraphConfig?.enabled)
    mode_mask |= ANALYTICAL_BIT_OVERLAY_GRAPH
  if (mode_mask > 0)
    params_array.push(`m=${mode_mask}`)

  if (snap.heightmapConfig.enabled) {
    let hm_diff: Partial<HeightmapConfig> = {}
    if (Math.abs(snap.heightmapConfig.elevationScale - 800000) > 1)
      hm_diff.elevationScale = snap.heightmapConfig.elevationScale
    if (snap.heightmapConfig.opacity !== undefined && Math.abs(snap.heightmapConfig.opacity - 0.9) > 0.005)
      hm_diff.opacity = snap.heightmapConfig.opacity
    if (snap.heightmapConfig.opacityByPercentile)
      hm_diff.opacityByPercentile = true
    if (snap.heightmapConfig.opacityByPercentileStrength !== undefined && Math.abs(snap.heightmapConfig.opacityByPercentileStrength - 1.0) > 0.01)
      hm_diff.opacityByPercentileStrength = snap.heightmapConfig.opacityByPercentileStrength
    if (snap.heightmapConfig.resolutionArcmin !== undefined && snap.heightmapConfig.resolutionArcmin !== 60)
      hm_diff.resolutionArcmin = snap.heightmapConfig.resolutionArcmin
    if (snap.heightmapConfig.heightScaleMode && snap.heightmapConfig.heightScaleMode !== 'linear')
      hm_diff.heightScaleMode = snap.heightmapConfig.heightScaleMode
    if (snap.heightmapConfig.blendWeight !== undefined && Math.abs(snap.heightmapConfig.blendWeight - 0.5) > 0.005)
      hm_diff.blendWeight = snap.heightmapConfig.blendWeight

    let sp_parts = serialiseHeightmapOverrides(hm_diff)
    if (sp_parts.length > 0)
      params_array.push(`sp=${sp_parts.join('~')}`)
  }

  if (snap.circleOverlayConfig.enabled) {
    let ci_diff: Partial<CircleOverlayConfig> = {}
    if (Math.abs(snap.circleOverlayConfig.percentileCutoff - 99) > 0.01)
      ci_diff.percentileCutoff = snap.circleOverlayConfig.percentileCutoff
    if (Math.abs(snap.circleOverlayConfig.baseRadius - 1.0) > 0.01)
      ci_diff.baseRadius = snap.circleOverlayConfig.baseRadius
    if (Math.abs(snap.circleOverlayConfig.strokeWidth - 2) > 0.01)
      ci_diff.strokeWidth = snap.circleOverlayConfig.strokeWidth
    if (Math.abs(snap.circleOverlayConfig.haloWidth - 1) > 0.01)
      ci_diff.haloWidth = snap.circleOverlayConfig.haloWidth

    let ci_parts = serialiseCircleOverrides(ci_diff)
    if (ci_parts.length > 0)
      params_array.push(`ci=${ci_parts.join('~')}`)
  }

  if (snap.countriesMode && snap.selectedCountryKeys.length > 0) {
    let clean_countries = snap.selectedCountryKeys
      .map((arg0_c) => encodeURIComponent(arg0_c.trim()))
      .filter((arg0_c) => arg0_c.length > 0)
    if (clean_countries.length > 0)
      params_array.push(`cs=${clean_countries.join(',')}`)
  }

  if (snap.overlayGraphConfig?.enabled) {
    let og_parts = serialiseOverlayGraphOverrides(snap.overlayGraphConfig)
    if (og_parts.length > 0)
      params_array.push(`og=${og_parts.join('~')}`)
  }

  //7. Visualisation overrides (`vi=`)
  let vis_diff: UrlVisualisationOverride = {}
  let def_pal = l_defaults.palette ?? 'Plasma'
  let def_inv = l_defaults.invertPalette ?? false
  let def_scale = l_defaults.scaleType ?? 'pseudo-log'
  let def_sigma = l_defaults.logSigma ?? 1.0
  let def_pct_norm = normaliseNumberListString(defaults.defaultPercentileBreaks || DEFAULT_PERCENTILE_LIST)

  if (Math.abs(snap.opacity - 0.85) > 0.005)
    vis_diff.opacity = snap.opacity
  if (layer_id !== 'default_basemap') {
    if (snap.colorPalette !== def_pal)
      vis_diff.colorPalette = snap.colorPalette
    if (snap.invertPalette !== def_inv)
      vis_diff.invertPalette = snap.invertPalette
    if (snap.clipMax)
      vis_diff.clipMax = true
    if (snap.scaleType !== def_scale)
      vis_diff.scaleType = snap.scaleType
    if (snap.scaleType === 'pseudo-log' && Math.abs(snap.logSigma - def_sigma) > 0.0005)
      vis_diff.logSigma = snap.logSigma
    if (snap.boundsMode !== 'Manual')
      vis_diff.boundsMode = snap.boundsMode
    if (snap.boundsMode === 'Manual') {
      if (snap.minValOverride.trim() !== '')
        vis_diff.minValOverride = snap.minValOverride.trim()
      if (snap.maxValOverride.trim() !== '')
        vis_diff.maxValOverride = snap.maxValOverride.trim()
    } else if (snap.boundsMode === 'Percentile') {
      let cur_pct = normaliseNumberListString(snap.percentileList)
      if (cur_pct && cur_pct !== def_pct_norm)
        vis_diff.percentileList = cur_pct
    } else if (snap.boundsMode === 'Absolute') {
      let cur_abs = normaliseNumberListString(snap.absoluteBreaks)
      if (cur_abs)
        vis_diff.absoluteBreaks = cur_abs
    }
  }
  if (snap.snapToKeyframes)
    vis_diff.snapToKeyframes = true

  let vi_parts = serialiseVisualisationOverrides(vis_diff)
  if (vi_parts.length > 0)
    params_array.push(`vi=${vi_parts.join('~')}`)

  //8. Grid downsampling / binning (`bn=<w>x<h>:<methodId>`)
  if (snap.binningConfig.enabled) {
    let bw = Math.max(60, Math.min(4320, Math.round(snap.binningConfig.width)))
    let bh = Math.max(30, Math.min(2160, Math.round(snap.binningConfig.height)))
    let bmethod = VALID_DOWNSAMPLE_METHODS.has(snap.binningConfig.method) ? snap.binningConfig.method : 'average'
    params_array.push(`bn=${bw}x${bh}:${encodeIdOrFallback('downsample_methods', bmethod)}`)
  }

  //9. Map display settings (`dp=`)
  let dp_parts: string[] = []
  if (snap.basemap && snap.basemap !== 'dark')
    dp_parts.push(`bm:${encodeIdOrFallback('basemaps', snap.basemap)}`)
  if (!snap.showGraticule)
    dp_parts.push('grat:0')
  if (snap.legendPosition && snap.legendPosition !== 'top-left')
    dp_parts.push(`leg:${encodeIdOrFallback('legend_positions', snap.legendPosition)}`)
  if (snap.lightMode)
    dp_parts.push('lm:1')
  if (!snap.showTooltips)
    dp_parts.push('tip:0')
  if (!snap.uiVisible)
    dp_parts.push('ui:0')
  if (dp_parts.length > 0)
    params_array.push(`dp=${dp_parts.join('~')}`)

  //Return statement
  return params_array.length > 0 ? `${path_segment}?${params_array.join('&')}` : path_segment
}


/**
 * Serialises partial border overrides into compound `k:v` tokens with numeric enum IDs.
 *
 * @param {Partial<HistoricalBordersConfig>} arg0_borders
 *
 * @returns {string[]}
 */
function serialiseBorderOverrides (arg0_borders: Partial<HistoricalBordersConfig>): string[] {
  //Convert from parameters
  let b = arg0_borders

  //Declare local instance variables
  let parts: string[] = []

  //Function body
  if (b.strokeColor) {
    let sc_tok = encodeColourUrlToken(b.strokeColor)
    if (sc_tok)
      parts.push(`sc:${sc_tok}`)
  }
  if (b.strokeWidth !== undefined)
    parts.push(`sw:${formatCompactNumber(b.strokeWidth, 2)}`)
  if (b.fillOpacity !== undefined)
    parts.push(`fo:${formatCompactNumber(b.fillOpacity, 2)}`)
  if (b.lineStyle)
    parts.push(`ls:${encodeIdOrFallback('border_line_styles', b.lineStyle)}`)
  if (b.borderStrokesAboveSettlements === false)
    parts.push('bsa:0')
  if (b.overlaysEnabled === false)
    parts.push('ov:0')
  if (b.prefixedNationalLabels)
    parts.push('pnl:1')
  if (b.showNationalLabels)
    parts.push('nl:1')
  if (b.showNativeNames)
    parts.push('nn:1')
  if (b.unifiedTiers) {
    let ut = b.unifiedTiers
    if (ut.adm0Visible !== DEFAULT_UNIFIED_TIERS.adm0Visible)
      parts.push(`t0v:${ut.adm0Visible ? 1 : 0}`)
    if (Math.abs(ut.adm0MinZoom - DEFAULT_UNIFIED_TIERS.adm0MinZoom) > 0.05)
      parts.push(`t0z:${formatCompactNumber(ut.adm0MinZoom, 1)}`)
    if (ut.adm1Visible !== DEFAULT_UNIFIED_TIERS.adm1Visible)
      parts.push(`t1v:${ut.adm1Visible ? 1 : 0}`)
    if (Math.abs(ut.adm1MinZoom - DEFAULT_UNIFIED_TIERS.adm1MinZoom) > 0.05)
      parts.push(`t1z:${formatCompactNumber(ut.adm1MinZoom, 1)}`)
    if (ut.adm2Visible !== DEFAULT_UNIFIED_TIERS.adm2Visible)
      parts.push(`t2v:${ut.adm2Visible ? 1 : 0}`)
    if (Math.abs(ut.adm2MinZoom - DEFAULT_UNIFIED_TIERS.adm2MinZoom) > 0.05)
      parts.push(`t2z:${formatCompactNumber(ut.adm2MinZoom, 1)}`)
    if (ut.adm3Visible !== DEFAULT_UNIFIED_TIERS.adm3Visible)
      parts.push(`t3v:${ut.adm3Visible ? 1 : 0}`)
    if (Math.abs(ut.adm3MinZoom - DEFAULT_UNIFIED_TIERS.adm3MinZoom) > 0.05)
      parts.push(`t3z:${formatCompactNumber(ut.adm3MinZoom, 1)}`)
  }

  //Return statement
  return parts
}


/**
 * Serialises partial circle overlay overrides into compound `k:v` tokens.
 *
 * @param {Partial<CircleOverlayConfig>} arg0_circle
 *
 * @returns {string[]}
 */
function serialiseCircleOverrides (arg0_circle: Partial<CircleOverlayConfig>): string[] {
  //Convert from parameters
  let c = arg0_circle

  //Declare local instance variables
  let parts: string[] = []

  //Function body
  if (c.percentileCutoff !== undefined)
    parts.push(`pc:${formatCompactNumber(c.percentileCutoff, 1)}`)
  if (c.baseRadius !== undefined)
    parts.push(`br:${formatCompactNumber(c.baseRadius, 2)}`)
  if (c.strokeWidth !== undefined)
    parts.push(`sw:${formatCompactNumber(c.strokeWidth, 1)}`)
  if (c.haloWidth !== undefined)
    parts.push(`hw:${formatCompactNumber(c.haloWidth, 1)}`)

  //Return statement
  return parts
}


/**
 * Serialises partial heightmap / 3D elevation overrides into compound `k:v` tokens.
 *
 * @param {Partial<HeightmapConfig>} arg0_heightmap
 *
 * @returns {string[]}
 */
function serialiseHeightmapOverrides (arg0_heightmap: Partial<HeightmapConfig>): string[] {
  //Convert from parameters
  let h = arg0_heightmap

  //Declare local instance variables
  let parts: string[] = []

  //Function body
  if (h.elevationScale !== undefined)
    parts.push(`es:${Math.round(h.elevationScale)}`)
  if (h.opacity !== undefined)
    parts.push(`op:${formatCompactNumber(h.opacity, 2)}`)
  if (h.opacityByPercentile !== undefined)
    parts.push(`obp:${h.opacityByPercentile ? 1 : 0}`)
  if (h.opacityByPercentileStrength !== undefined)
    parts.push(`obps:${formatCompactNumber(h.opacityByPercentileStrength, 2)}`)
  if (h.resolutionArcmin !== undefined)
    parts.push(`res:${Math.round(h.resolutionArcmin)}`)
  if (h.heightScaleMode)
    parts.push(`hsm:${encodeIdOrFallback('spike_scale_modes', h.heightScaleMode)}`)
  if (h.blendWeight !== undefined)
    parts.push(`bw:${formatCompactNumber(h.blendWeight, 2)}`)

  //Return statement
  return parts
}


/**
 * Serialises partial Overlay Graph overrides into compound `k:v` tokens.
 *
 * @param {ParsedUrlState['overlayGraph'] | OverlayGraphConfig} arg0_overlay_graph
 *
 * @returns {string[]}
 */
function serialiseOverlayGraphOverrides (
  arg0_overlay_graph: ParsedUrlState['overlayGraph'] | OverlayGraphConfig
): string[] {
  //Convert from parameters
  let og = arg0_overlay_graph

  //Guard clauses
  if (!og)
    return []

  //Declare local instance variables
  let def_app = DEFAULT_OVERLAY_GRAPH_APPEARANCE
  let def_cfg = DEFAULT_OVERLAY_GRAPH_CONFIG
  let parts: string[] = []

  //Function body
  if (og.borderMode && og.borderMode !== def_cfg.borderMode)
    parts.push(`bm:${og.borderMode}`)
  let norm_rp = normaliseOverlayGraphRegionPreset(og.regionPreset)
  if (norm_rp !== 'world')
    parts.push(`rp:${norm_rp}`)
  if (og.showStatisticalRegions)
    parts.push('sr:1')
  if (og.locked)
    parts.push('lk:1')
  if (Array.isArray(og.windows) && og.windows.length === 0) {
    parts.push('ord:none')
  } else if (og.chartOrder) {
    if (og.chartOrder.length === 0) {
      parts.push('ord:none')
    } else {
      let code_map: Record<string, string> = {
        area: 'a',
        cities: 'c',
        economy: 'e',
        events: 'v',
        gini: 'g',
        population: 'p',
        pyramids: 'y',
        sectors: 's',
      }
      let ord_str = og.chartOrder.map((arg0_id) => code_map[arg0_id] || '').join('')
      if (ord_str.length > 0 && ord_str !== 'epgc')
        parts.push(`ord:${ord_str}`)
    }
  }
  if (og.eventBoxWidthPx !== undefined && Math.round(og.eventBoxWidthPx) !== (def_cfg.eventBoxWidthPx ?? 540))
    parts.push(`ebw:${Math.round(og.eventBoxWidthPx)}`)
  if (og.counts) {
    if (og.counts.nw !== undefined && og.counts.nw !== def_cfg.counts.nw) parts.push(`nw:${Math.round(og.counts.nw)}`)
    if (og.counts.sw !== undefined && og.counts.sw !== def_cfg.counts.sw) parts.push(`sw:${Math.round(og.counts.sw)}`)
    if (og.counts.ne !== undefined && og.counts.ne !== def_cfg.counts.ne) parts.push(`ne:${Math.round(og.counts.ne)}`)
    if (og.counts.se !== undefined && og.counts.se !== def_cfg.counts.se) parts.push(`se:${Math.round(og.counts.se)}`)
    if (og.counts.area !== undefined && og.counts.area !== (def_cfg.counts.area ?? 20)) parts.push(`ar:${Math.round(og.counts.area)}`)
    if (og.counts.pyramids !== undefined && og.counts.pyramids !== (def_cfg.counts.pyramids ?? 10)) parts.push(`py:${Math.round(og.counts.pyramids)}`)
    if (og.counts.sectors !== undefined && og.counts.sectors !== (def_cfg.counts.sectors ?? 10)) parts.push(`sc:${Math.round(og.counts.sectors)}`)
  }
  if (og.size) {
    if (og.size.width !== undefined && Math.round(og.size.width) !== def_cfg.size.width)
      parts.push(`w:${Math.round(og.size.width)}`)
    if (og.size.height !== undefined && Math.round(og.size.height) !== def_cfg.size.height)
      parts.push(`h:${Math.round(og.size.height)}`)
  }
  if (og.position) {
    parts.push(`lx:${Math.round(og.position.left)}`)
    parts.push(`by:${Math.round(og.position.bottom)}`)
  }
  if (og.appearance) {
    let a = og.appearance
    if (a.fontColour && !areCssColoursEqual(a.fontColour, def_app.fontColour)) {
      let fc_tok = a.fontColour === 'auto' ? 'auto' : encodeColourUrlToken(a.fontColour)
      if (fc_tok)
        parts.push(`fc:${fc_tok}`)
    }
    if (a.fontColourMode && a.fontColourMode !== def_app.fontColourMode)
      parts.push(`fcm:${a.fontColourMode}`)
    if (a.graphWidthPct !== undefined && Math.round(a.graphWidthPct) !== def_app.graphWidthPct)
      parts.push(`gw:${Math.round(a.graphWidthPct)}`)
    if (a.strokeColourMode && a.strokeColourMode !== def_app.strokeColourMode)
      parts.push(`scm:${a.strokeColourMode}`)
    if (a.customStrokeColour && !areCssColoursEqual(a.customStrokeColour, def_app.customStrokeColour)) {
      let csc_tok = encodeColourUrlToken(a.customStrokeColour)
      if (csc_tok)
        parts.push(`csc:${csc_tok}`)
    }
    if (a.axisColour && !areCssColoursEqual(a.axisColour, def_app.axisColour)) {
      let ac_tok = a.axisColour === 'auto' ? 'auto' : encodeColourUrlToken(a.axisColour)
      if (ac_tok)
        parts.push(`ac:${ac_tok}`)
    }
    if (a.gridColour && !areCssColoursEqual(a.gridColour, def_app.gridColour)) {
      let gc_tok = a.gridColour === 'auto' ? 'auto' : encodeColourUrlToken(a.gridColour)
      if (gc_tok)
        parts.push(`gc:${gc_tok}`)
    }
    if (a.lineWidth !== undefined && Math.abs(a.lineWidth - def_app.lineWidth) > 0.01)
      parts.push(`lw:${formatCompactNumber(a.lineWidth, 2)}`)
    if (a.barOpacity !== undefined && Math.abs(a.barOpacity - def_app.barOpacity) > 0.005)
      parts.push(`bo:${formatCompactNumber(a.barOpacity, 2)}`)
    if (a.fontScale !== undefined && Math.abs(a.fontScale - def_app.fontScale) > 0.005)
      parts.push(`fs:${formatCompactNumber(a.fontScale, 2)}`)
    if (a.backgroundOpacity !== undefined && Math.abs(a.backgroundOpacity - def_app.backgroundOpacity) > 0.005)
      parts.push(`bgo:${formatCompactNumber(a.backgroundOpacity, 2)}`)
    if (a.eventBoxBgOpacity !== undefined && Math.abs(a.eventBoxBgOpacity - (def_app.eventBoxBgOpacity ?? 0.55)) > 0.005)
      parts.push(`ebo:${formatCompactNumber(a.eventBoxBgOpacity, 2)}`)
    if (a.showTextHalo !== undefined && a.showTextHalo !== def_app.showTextHalo)
      parts.push(`th:${a.showTextHalo ? 1 : 0}`)
    if (a.showGridlines !== undefined && a.showGridlines !== def_app.showGridlines)
      parts.push(`gl:${a.showGridlines ? 1 : 0}`)
    if (a.showWorldIndicators !== undefined && a.showWorldIndicators !== def_app.showWorldIndicators)
      parts.push(`wi:${a.showWorldIndicators ? 1 : 0}`)
    if (a.worldGdpMode && a.worldGdpMode !== def_app.worldGdpMode)
      parts.push(`wgm:${a.worldGdpMode}`)
    if (a.worldGdpAfterYear !== undefined && a.worldGdpAfterYear !== null && a.worldGdpAfterYear !== def_app.worldGdpAfterYear)
      parts.push(`wga:${Math.round(a.worldGdpAfterYear)}`)
    if (a.worldPopMode && a.worldPopMode !== def_app.worldPopMode)
      parts.push(`wpm:${a.worldPopMode}`)
    if (a.worldPopAfterYear !== undefined && a.worldPopAfterYear !== null && a.worldPopAfterYear !== def_app.worldPopAfterYear)
      parts.push(`wpa:${Math.round(a.worldPopAfterYear)}`)
    if (a.worldIndicatorScale !== undefined && Math.abs(a.worldIndicatorScale - def_app.worldIndicatorScale) > 0.01)
      parts.push(`wis:${formatCompactNumber(a.worldIndicatorScale, 2)}`)
    if (a.timeWindow && a.timeWindow !== def_app.timeWindow)
      parts.push(`tw:${a.timeWindow}`)
    if (a.yScale && a.yScale !== def_app.yScale)
      parts.push(`ys:${a.yScale}`)
    if (a.giniSortMode && a.giniSortMode !== def_app.giniSortMode)
      parts.push(`gs:${a.giniSortMode}`)
  }

  //Return statement
  return parts
}


/**
 * Serialises partial Stadestér overrides into compound `k:v` tokens with numeric enum IDs.
 *
 * @param {Partial<StadesterConfig>} arg0_stadester
 *
 * @returns {string[]}
 */
function serialiseStadesterOverrides (arg0_stadester: Partial<StadesterConfig>): string[] {
  //Convert from parameters
  let s = arg0_stadester

  //Declare local instance variables
  let parts: string[] = []

  //Function body
  if (s.colorMode)
    parts.push(`cm:${encodeIdOrFallback('stadester_color_modes', s.colorMode)}`)
  if (s.growthPalette)
    parts.push(`gp:${encodeIdOrFallback('palettes', s.growthPalette)}`)
  if (s.populationPalette)
    parts.push(`pp:${encodeIdOrFallback('palettes', s.populationPalette)}`)
  if (s.regionPalette)
    parts.push(`rp:${encodeIdOrFallback('palettes', s.regionPalette)}`)
  if (s.filled !== undefined)
    parts.push(`f:${s.filled ? 1 : 0}`)
  if (s.halo !== undefined)
    parts.push(`h:${s.halo ? 1 : 0}`)
  if (s.opacity !== undefined)
    parts.push(`op:${formatCompactNumber(s.opacity, 2)}`)
  if (s.minPop !== undefined)
    parts.push(`mp:${Math.round(s.minPop)}`)
  if (s.maxCities !== undefined)
    parts.push(`mc:${Math.round(s.maxCities)}`)
  if (s.bubbleSize !== undefined)
    parts.push(`bs:${formatCompactNumber(s.bubbleSize, 2)}`)
  if (s.largeCityContrast !== undefined)
    parts.push(`lc:${formatCompactNumber(s.largeCityContrast, 2)}`)
  if (s.showLabels !== undefined)
    parts.push(`lb:${s.showLabels ? 1 : 0}`)
  if (s.labelBackgroundColor) {
    let lbg_tok = encodeColourUrlToken(s.labelBackgroundColor)
    if (lbg_tok)
      parts.push(`lbg:${lbg_tok}`)
  }
  if (s.labelCollision !== undefined)
    parts.push(`col:${s.labelCollision ? 1 : 0}`)
  if (s.labelFontSize !== undefined)
    parts.push(`lfs:${formatCompactNumber(s.labelFontSize, 2)}`)
  if (s.labelGuaranteedTopN !== undefined)
    parts.push(`ltn:${Math.round(s.labelGuaranteedTopN)}`)
  if (s.labelHalo !== undefined)
    parts.push(`lh:${s.labelHalo ? 1 : 0}`)
  if (s.labelOpacity !== undefined)
    parts.push(`lo:${formatCompactNumber(s.labelOpacity, 2)}`)
  if (s.labelPadding !== undefined)
    parts.push(`lp:${s.labelPadding ? 1 : 0}`)
  if (s.heuristicCulling !== undefined)
    parts.push(`hc:${s.heuristicCulling ? 1 : 0}`)
  if (s.showCapitals !== undefined)
    parts.push(`cap:${s.showCapitals ? 1 : 0}`)
  if (s.showCapitalUnderlines !== undefined)
    parts.push(`cu:${s.showCapitalUnderlines ? 1 : 0}`)
  if (s.capitalColorMode)
    parts.push(`ccm:${encodeIdOrFallback('capital_color_modes', s.capitalColorMode)}`)
  if (s.capitalConstantColor) {
    let ccc_tok = encodeColourUrlToken(s.capitalConstantColor)
    if (ccc_tok)
      parts.push(`ccc:${ccc_tok}`)
  }
  if (Array.isArray(s.selectedRegions) && s.selectedRegions.length > 0)
    parts.push(`sr:${s.selectedRegions.map((arg0_r) => encodeQueryToken(arg0_r)).join(',')}`)
  if (Array.isArray(s.excludedRegions) && s.excludedRegions.length > 0)
    parts.push(`er:${s.excludedRegions.map((arg0_r) => encodeQueryToken(arg0_r)).join(',')}`)

  //Return statement
  return parts
}


/**
 * Serialises variable selector dictionaries using permanent numeric key & option IDs where available.
 *
 * @param {Record<string, string | string[]>} arg0_selectors
 *
 * @returns {string[]}
 */
function serialiseVariableSelectors (arg0_selectors: Record<string, string | string[]>): string[] {
  //Convert from parameters
  let selectors = arg0_selectors

  //Declare local instance variables
  let sel_keys = Object.keys(selectors).sort()
  let sel_parts: string[] = []

  //Function body
  for (let i = 0; i < sel_keys.length; i++) {
    let sk = sel_keys[i]
    let raw_v = selectors[sk]
    let vals = Array.isArray(raw_v) ? raw_v : (raw_v ? [raw_v] : [])
    let clean_vals = vals.filter((arg0_v) => typeof arg0_v === 'string' && arg0_v.length > 0)
    if (clean_vals.length === 0)
      continue

    let sk_id = resolveUrlKeyToId('variable_selector_keys', sk)
    let all_opts_numeric = sk_id !== undefined
    let encoded_vals: string[] = []
    if (all_opts_numeric) {
      for (let x = 0; x < clean_vals.length; x++) {
        let opt_id = resolveSelectorOptionKeyToId(sk, clean_vals[x])
        if (opt_id === undefined) {
          all_opts_numeric = false
          break
        }
        encoded_vals.push(String(opt_id))
      }
    }

    if (all_opts_numeric && sk_id !== undefined)
      sel_parts.push(`${sk_id}:${encoded_vals.join(',')}`)
    else
      sel_parts.push(`${encodeQueryToken(sk)}:${clean_vals.map(encodeQueryToken).join(',')}`)
  }

  //Return statement
  return sel_parts
}


/**
 * Serialises partial visualisation overrides into compound `k:v` tokens with numeric enum IDs.
 *
 * @param {UrlVisualisationOverride} arg0_vis
 *
 * @returns {string[]}
 */
function serialiseVisualisationOverrides (arg0_vis: UrlVisualisationOverride): string[] {
  //Convert from parameters
  let v = arg0_vis

  //Declare local instance variables
  let parts: string[] = []

  //Function body
  if (v.opacity !== undefined)
    parts.push(`op:${formatCompactNumber(v.opacity, 2)}`)
  if (v.colorPalette)
    parts.push(`pal:${encodeIdOrFallback('palettes', v.colorPalette)}`)
  if (v.invertPalette !== undefined)
    parts.push(`inv:${v.invertPalette ? 1 : 0}`)
  if (v.clipMax !== undefined)
    parts.push(`clip:${v.clipMax ? 1 : 0}`)
  if (v.scaleType)
    parts.push(`sc:${encodeIdOrFallback('scale_types', v.scaleType)}`)
  if (v.logSigma !== undefined)
    parts.push(`sig:${formatCompactNumber(v.logSigma, 4)}`)
  if (v.boundsMode)
    parts.push(`bm:${encodeIdOrFallback('bounds_modes', v.boundsMode)}`)
  if (v.minValOverride !== undefined)
    parts.push(`min:${encodeQueryToken(v.minValOverride)}`)
  if (v.maxValOverride !== undefined)
    parts.push(`max:${encodeQueryToken(v.maxValOverride)}`)
  if (v.percentileList)
    parts.push(`pct:${normaliseNumberListString(v.percentileList)}`)
  if (v.absoluteBreaks)
    parts.push(`abs:${normaliseNumberListString(v.absoluteBreaks)}`)
  if (v.snapToKeyframes !== undefined)
    parts.push(`snap:${v.snapToKeyframes ? 1 : 0}`)

  //Return statement
  return parts
}
