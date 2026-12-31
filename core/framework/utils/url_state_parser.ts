/**
 * Shared URL state parser for Confoederatio Dataview.
 *
 * Decodes both compact numeric-ID + UF-timestamp v1 URLs
 * (`/@lat,lng,zoomz?t=833034240&l=500&s=3&b=1`) and all legacy string-based URLs
 * (`?d=1583-11-14&proj=Mercator&l=anthromes&stad=stadester_2.0&bord=defacto_borders`)
 * into a unified, sanitised `ParsedUrlState`.
 *
 * @module core/framework/utils/url_state_parser
 */

import {
  DEFAULT_UNIFIED_TIERS,
  normaliseBorderDatasetId,
  normaliseOverlayGraphRegionPreset,
  type BoundsMode,
  type CircleOverlayConfig,
  type ColorPalette,
  type DownsampleMethod,
  type HeightmapConfig,
  type HistoricalBordersConfig,
  type OverlayGraphAppearanceConfig,
  type OverlayGraphBorderMode,
  type OverlayGraphChartId,
  type OverlayGraphChartOrder,
  type OverlayGraphCountsConfig,
  type OverlayGraphFontColourMode,
  type OverlayGraphGiniSortMode,
  type OverlayGraphScaleMode,
  type OverlayGraphStrokeColourMode,
  type OverlayGraphTimeWindow,
  type OverlayGraphWorldIndicatorMode,
  type ScaleType,
  type SpikeHeightScaleMode,
  type StadesterColorMode,
  type StadesterConfig,
  type UnifiedBorderTierConfig,
} from '../geopng/types.ts'
import {
  resolveSelectorOptionTokenToKey,
  resolveUrlTokenToKey,
  type UrlIdNamespace,
} from './url_id_registry.ts'
import { isVideoRenderAllowedInBrowser } from '../video_render/video_render_port_guard.ts'
import {
  ANALYTICAL_BIT_CIRCLE,
  ANALYTICAL_BIT_COUNTRY,
  ANALYTICAL_BIT_OVERLAY_GRAPH,
  ANALYTICAL_BIT_SPIKE,
  CAMERA_PATH_REGEX,
  VALID_BASEMAPS,
  VALID_BOUNDS_MODES,
  VALID_DOWNSAMPLE_METHODS,
  VALID_LEGEND_POSITIONS,
  VALID_PALETTES,
  VALID_PROJECTIONS,
  VALID_RSNA_GRANULARITIES,
  VALID_RSNA_SOURCES,
  VALID_SPIKE_MODES,
  VALID_STADESTER_COLOR_MODES,
  isDynamicMapUrl,
  normaliseAngle,
  normaliseLongitude,
  normaliseNumberListString,
  parseBoolToken,
  parseCompoundMap,
  parseHexColourToken,
  parseNumberToken,
  parseUrlDateToken,
  parseUrlUfTimestampToken,
  type LegendPosition,
  type ParsedUrlState,
  type UrlCameraState,
  type UrlDisplayOverride,
  type UrlRsnaOverride,
  type UrlVisualisationOverride,
} from './url_state_codec.ts'


/**
 * Resolves a numeric ID or legacy string token using the permanent ID registry,
 * falling back to the raw string if valid under an optional allow-set.
 *
 * @param {UrlIdNamespace} arg0_namespace
 * @param {string | undefined} arg1_raw
 * @param {Set<string>} [arg2_valid_set]
 *
 * @returns {string | undefined}
 */
function decodeEnumToken (
  arg0_namespace: UrlIdNamespace,
  arg1_raw: string | undefined,
  arg2_valid_set?: Set<string>
): string | undefined {
  //Convert from parameters
  let namespace = arg0_namespace
  let raw = (arg1_raw || '').trim()
  let valid_set = arg2_valid_set

  //Guard clauses
  if (!raw)
    return undefined

  //Function body
  let resolved = resolveUrlTokenToKey(namespace, raw)
  if (resolved) {
    if (!valid_set || valid_set.has(resolved))
      return resolved
  }

  if (valid_set && valid_set.has(raw))
    return raw

  //Return statement
  return undefined
}


export interface ParseUrlStateOptions {
  allowVideoRender?: boolean
}


/**
 * Parses a URL pathname and query string into a sanitised `ParsedUrlState`.
 * Supports both compact numeric-ID + UF-timestamp v1 URLs and legacy string URLs.
 *
 * @param {string} arg0_pathname
 * @param {string} [arg1_search='']
 * @param {Date} [arg2_now]
 * @param {ParseUrlStateOptions} [arg3_options]
 *
 * @returns {ParsedUrlState}
 */
export function parseUrlState (
  arg0_pathname: string,
  arg1_search: string = '',
  arg2_now?: Date,
  arg3_options?: ParseUrlStateOptions
): ParsedUrlState {
  //Convert from parameters
  let pathname = String(arg0_pathname || '/')
  let search = String(arg1_search || '')
  let now = (arg2_now) ? arg2_now : new Date()
  let options = (arg3_options) ? arg3_options : {}

  //Declare local instance variables
  let allow_video_render = options.allowVideoRender !== undefined
    ? Boolean(options.allowVideoRender)
    : isVideoRenderAllowedInBrowser()
  let cam_match = pathname.match(CAMERA_PATH_REGEX)
  let params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search)
  let result: ParsedUrlState = {
    hasAnyState: false,
    isDynamicUrl: isDynamicMapUrl(pathname, search),
    isHeadlessExport: allow_video_render && params.get('export_mode') === '1',
    isOgCapture: params.get('og_capture') === '1',
  }

  //Function body
  //1. Camera from `/@lat,lng,zoomz[,pitchp][,bearingb]` or legacy fallback query params
  let camera: Partial<UrlCameraState> = {}
  if (cam_match) {
    let lat = parseNumberToken(cam_match[1], -90, 90)
    let lng = parseNumberToken(cam_match[2])
    let zoom = parseNumberToken(cam_match[3], 0, 18)
    let pitch = parseNumberToken(cam_match[4], 0, 85)
    let bearing = parseNumberToken(cam_match[5])
    if (lat !== undefined)
      camera.lat = lat
    if (lng !== undefined)
      camera.lng = normaliseLongitude(lng)
    if (zoom !== undefined)
      camera.zoom = zoom
    if (pitch !== undefined)
      camera.pitch = pitch
    if (bearing !== undefined)
      camera.bearing = normaliseAngle(bearing)
  } else {
    let q_lat = parseNumberToken(params.get('lat'), -90, 90)
    let q_lng = parseNumberToken(params.get('lng'))
    let q_zoom = parseNumberToken(params.get('zoom'), 0, 18)
    if (q_lat !== undefined)
      camera.lat = q_lat
    if (q_lng !== undefined)
      camera.lng = normaliseLongitude(q_lng)
    if (q_zoom !== undefined)
      camera.zoom = q_zoom
  }
  if (Object.keys(camera).length > 0) {
    result.camera = camera
    result.hasAnyState = true
  }

  //2. Temporal state: native UF timestamp (`t=`) takes priority, with legacy `d=` / `date=` fallback
  let raw_uf_ts = params.get('t')
  let parsed_time = raw_uf_ts ? parseUrlUfTimestampToken(raw_uf_ts, now) : null
  if (!parsed_time) {
    let raw_legacy_date = params.get('d') || params.get('date')
    if (raw_legacy_date)
      parsed_time = parseUrlDateToken(raw_legacy_date, now)
  }
  if (parsed_time) {
    result.dateObj = parsed_time.dateObj
    result.isNow = parsed_time.isNow
    result.timelineYear = parsed_time.timelineYear
    result.ufTimestamp = parsed_time.ufTimestamp
    result.hasAnyState = true
  }

  //3. Projection (`p=` numeric ID or legacy `proj=` / `projection=`)
  let raw_proj = (params.get('p') || params.get('proj') || params.get('projection') || '').trim()
  if (raw_proj) {
    let resolved_proj = resolveUrlTokenToKey('projections', raw_proj) || VALID_PROJECTIONS[raw_proj.toLowerCase()]
    if (resolved_proj && VALID_PROJECTIONS[resolved_proj.toLowerCase()]) {
      result.projection = VALID_PROJECTIONS[resolved_proj.toLowerCase()]
      result.hasAnyState = true
    }
  }

  //4. Active Layer & Variable Selectors (`l=` numeric ID or legacy string)
  let raw_layer = (params.get('l') || params.get('layer') || '').trim()
  if (raw_layer) {
    let resolved_layer = resolveUrlTokenToKey('layers', raw_layer)
    if (resolved_layer) {
      result.activeLayerId = resolved_layer
      result.hasAnyState = true
    } else if (!/^\d+$/.test(raw_layer) && /^[A-Za-z0-9_.-]+$/.test(raw_layer)) {
      result.activeLayerId = raw_layer
      result.hasAnyState = true
    }
  }

  let raw_vars = params.get('v') || params.get('vars')
  if (raw_vars) {
    let var_map = parseCompoundMap(raw_vars)
    let parsed_selectors: Record<string, string[]> = {}
    let var_keys = Object.keys(var_map)
    for (let i = 0; i < var_keys.length; i++) {
      let raw_vk = var_keys[i]
      let is_numeric_vk = /^\d+$/.test(raw_vk)
      let vk = is_numeric_vk ? resolveUrlTokenToKey('variable_selector_keys', raw_vk) : raw_vk
      if (!vk || !/^[A-Za-z0-9_-]+$/.test(vk))
        continue

      let raw_tokens = var_map[raw_vk].split(',').map((arg0_s) => arg0_s.trim()).filter((arg0_s) => arg0_s.length > 0)
      let vals: string[] = []
      for (let x = 0; x < raw_tokens.length; x++) {
        let tok = raw_tokens[x]
        if (is_numeric_vk) {
          let resolved_opt = resolveSelectorOptionTokenToKey(vk, tok)
          if (resolved_opt && /^[A-Za-z0-9_.-]+$/.test(resolved_opt))
            vals.push(resolved_opt)
        } else if (/^[A-Za-z0-9_.-]+$/.test(tok)) {
          vals.push(tok)
        }
      }
      if (vals.length > 0)
        parsed_selectors[vk] = vals
    }
    if (Object.keys(parsed_selectors).length > 0) {
      result.activeVariableSelectors = parsed_selectors
      result.hasAnyState = true
    }
  }

  let sync_month = parseBoolToken(params.get('sm') || undefined)
  if (sync_month !== undefined) {
    result.syncMonthWithTimeline = sync_month
    result.hasAnyState = true
  }

  let raw_lm = (params.get('lm') || params.get('lsm') || '').trim()
  if (raw_lm) {
    let resolved_lm = resolveUrlTokenToKey('render_modes', raw_lm) || raw_lm.toLowerCase()
    if (resolved_lm === 'raster' || resolved_lm === 'vector') {
      result.landSurfaceMode = resolved_lm
      result.hasAnyState = true
    }
  }

  let raw_iso = params.get('iso')
  if (raw_iso !== null && raw_iso !== '') {
    let iso_tokens = raw_iso.split(',')
    let parsed_iso_list: number[] = []
    for (let i = 0; i < iso_tokens.length; i++) {
      let parsed_iso = parseInt(iso_tokens[i].trim(), 10)
      if (Number.isFinite(parsed_iso) && !parsed_iso_list.includes(parsed_iso))
        parsed_iso_list.push(parsed_iso)
    }
    if (parsed_iso_list.length > 0) {
      result.isolatedCategoryIds = parsed_iso_list
      result.hasAnyState = true
    }
  }

  let raw_exc = params.get('exc')
  if (raw_exc !== null && raw_exc !== '') {
    let exc_tokens = raw_exc.split(',')
    let parsed_exc_list: number[] = []
    for (let i = 0; i < exc_tokens.length; i++) {
      let parsed_exc = parseInt(exc_tokens[i].trim(), 10)
      if (Number.isFinite(parsed_exc) && !parsed_exc_list.includes(parsed_exc))
        parsed_exc_list.push(parsed_exc)
    }
    if (parsed_exc_list.length > 0) {
      result.excludedCategoryIds = parsed_exc_list
      result.hasAnyState = true
    }
  }

  let raw_rsna = params.get('r') || params.get('rsna')
  if (raw_rsna) {
    let rm = parseCompoundMap(raw_rsna)
    let rsna_ov: UrlRsnaOverride = {}
    if (rm.b) {
      let resolved_b = resolveUrlTokenToKey('rsna_buckets', rm.b)
      if (resolved_b)
        rsna_ov.bucket = resolved_b
      else if (!/^\d+$/.test(rm.b) && /^[A-Za-z0-9_.-]+$/.test(rm.b))
        rsna_ov.bucket = rm.b
    }
    if (rm.i && /^[A-Za-z0-9_.-]+$/.test(rm.i))
      rsna_ov.indicator = rm.i
    let resolved_s = decodeEnumToken('rsna_sources', rm.s, VALID_RSNA_SOURCES)
    if (resolved_s)
      rsna_ov.source = resolved_s as UrlRsnaOverride['source']
    let resolved_g = decodeEnumToken('rsna_granularities', rm.g, VALID_RSNA_GRANULARITIES)
    if (resolved_g)
      rsna_ov.granularity = resolved_g as UrlRsnaOverride['granularity']
    let rw = parseNumberToken(rm.w, 1, 100)
    if (rw !== undefined)
      rsna_ov.windowYears = Math.round(rw)
    if (Object.keys(rsna_ov).length > 0) {
      result.rsna = rsna_ov
      result.hasAnyState = true
    }
  }

  //5. Stadestér overlay & display settings (`s=` / `so=` or legacy `stad=` / `st=`)
  let raw_s = params.get('s')
  let raw_stad = params.get('stad')
  let raw_so = params.get('so') || params.get('st')
  if (raw_s !== null || raw_stad !== null || raw_so !== null) {
    let stad_ov: Partial<StadesterConfig> & { enabled?: boolean } = {}
    let stad_token = (raw_s !== null) ? raw_s.trim() : (raw_stad !== null ? raw_stad.trim() : null)
    if (stad_token !== null) {
      if (stad_token === '0' || stad_token.toLowerCase() === 'false') {
        stad_ov.enabled = false
      } else if (raw_s === null && (stad_token === '1' || stad_token.toLowerCase() === 'true')) {
        //Legacy `?stad=1` enabled default dataset without pinning a version
        stad_ov.enabled = true
      } else {
        let resolved_stad = resolveUrlTokenToKey('stadester_datasets', stad_token)
        if (resolved_stad === 'off') {
          stad_ov.enabled = false
        } else if (resolved_stad) {
          stad_ov.enabled = true
          stad_ov.dataset = resolved_stad
        } else if (!/^\d+$/.test(stad_token) && /^[A-Za-z0-9_.-]+$/.test(stad_token)) {
          stad_ov.enabled = true
          stad_ov.dataset = stad_token
        }
      }
    }
    if (raw_so) {
      let sm = parseCompoundMap(raw_so)
      let cm = decodeEnumToken('stadester_color_modes', sm.cm, VALID_STADESTER_COLOR_MODES)
      if (cm)
        stad_ov.colorMode = cm as StadesterColorMode
      let gp = decodeEnumToken('palettes', sm.gp, VALID_PALETTES)
      if (gp)
        stad_ov.growthPalette = gp
      let pp = decodeEnumToken('palettes', sm.pp, VALID_PALETTES)
      if (pp)
        stad_ov.populationPalette = pp
      if (sm.rp) {
        let rp = resolveUrlTokenToKey('palettes', sm.rp) || sm.rp
        if (rp === 'Default' || VALID_PALETTES.has(rp))
          stad_ov.regionPalette = rp
      }
      let f = parseBoolToken(sm.f)
      if (f !== undefined)
        stad_ov.filled = f
      let h = parseBoolToken(sm.h)
      if (h !== undefined)
        stad_ov.halo = h
      let op = parseNumberToken(sm.op, 0.1, 1.0)
      if (op !== undefined)
        stad_ov.opacity = op
      let mp = parseNumberToken(sm.mp, 0, 50000000)
      if (mp !== undefined)
        stad_ov.minPop = mp
      let mc = parseNumberToken(sm.mc, 0, 250000)
      if (mc !== undefined)
        stad_ov.maxCities = Math.round(mc)
      let bs = parseNumberToken(sm.bs, 0.01, 10.0)
      if (bs !== undefined)
        stad_ov.bubbleSize = bs
      let lc = parseNumberToken(sm.lc, 0.2, 5.0)
      if (lc !== undefined)
        stad_ov.largeCityContrast = lc
      let lb = parseBoolToken(sm.lb)
      if (lb !== undefined)
        stad_ov.showLabels = lb
      let lbg = parseHexColourToken(sm.lbg)
      if (lbg)
        stad_ov.labelBackgroundColor = lbg
      let col = parseBoolToken(sm.col)
      if (col !== undefined)
        stad_ov.labelCollision = col
      let lfs = parseNumberToken(sm.lfs, 0.5, 2.0)
      if (lfs !== undefined)
        stad_ov.labelFontSize = lfs
      let ltn = parseNumberToken(sm.ltn, 0, 5000)
      if (ltn !== undefined)
        stad_ov.labelGuaranteedTopN = Math.round(ltn)
      let lh = parseBoolToken(sm.lh)
      if (lh !== undefined)
        stad_ov.labelHalo = lh
      let lo = parseNumberToken(sm.lo, 0, 1.0)
      if (lo !== undefined)
        stad_ov.labelOpacity = lo
      let lp = parseBoolToken(sm.lp)
      if (lp !== undefined)
        stad_ov.labelPadding = lp
      let hc = parseBoolToken(sm.hc)
      if (hc !== undefined)
        stad_ov.heuristicCulling = hc
      let cap = parseBoolToken(sm.cap)
      if (cap !== undefined)
        stad_ov.showCapitals = cap
      let cu = parseBoolToken(sm.cu)
      if (cu !== undefined)
        stad_ov.showCapitalUnderlines = cu
      let ccm = resolveUrlTokenToKey('capital_color_modes', sm.ccm) || sm.ccm
      if (ccm === 'state' || ccm === 'constant')
        stad_ov.capitalColorMode = ccm
      let ccc = parseHexColourToken(sm.ccc)
      if (ccc)
        stad_ov.capitalConstantColor = ccc
      if (sm.sr) {
        let sr_list = sm.sr
          .split(',')
          .map((arg0_tok) => arg0_tok.trim())
          .filter((arg0_tok) => /^[A-Za-z0-9_-]+$/.test(arg0_tok))
        if (sr_list.length > 0)
          stad_ov.selectedRegions = Array.from(new Set(sr_list))
      }
      if (sm.er) {
        let er_list = sm.er
          .split(',')
          .map((arg0_tok) => arg0_tok.trim())
          .filter((arg0_tok) => /^[A-Za-z0-9_-]+$/.test(arg0_tok))
        if (er_list.length > 0)
          stad_ov.excludedRegions = Array.from(new Set(er_list))
      }
    }
    if (Object.keys(stad_ov).length > 0) {
      result.stadester = stad_ov
      result.hasAnyState = true
    }
  }

  //6. Historical borders / Atlas overlay (`b=` / `bo=` or legacy `bord=` / `bs=`)
  let raw_b = params.get('b')
  let raw_bord = params.get('bord')
  let raw_bo = params.get('bo') || params.get('bs')
  if (raw_b !== null || raw_bord !== null || raw_bo !== null) {
    let bord_ov: Partial<HistoricalBordersConfig> & { enabled?: boolean } = {}
    let bord_token = (raw_b !== null) ? raw_b.trim() : (raw_bord !== null ? raw_bord.trim() : null)
    if (bord_token !== null) {
      if (bord_token === '0' || bord_token.toLowerCase() === 'false') {
        bord_ov.enabled = false
      } else if (raw_b === null && (bord_token === '1' || bord_token.toLowerCase() === 'true')) {
        //Legacy `?bord=1` enabled default borders without pinning a dataset
        bord_ov.enabled = true
      } else {
        let resolved_bord = resolveUrlTokenToKey('border_datasets', bord_token)
        if (resolved_bord === 'off') {
          bord_ov.enabled = false
        } else if (resolved_bord) {
          bord_ov.enabled = true
          bord_ov.dataset = normaliseBorderDatasetId(resolved_bord, 'defacto_borders')
        } else if (!/^\d+$/.test(bord_token) && /^[A-Za-z0-9_.-]+$/.test(bord_token)) {
          bord_ov.enabled = true
          bord_ov.dataset = normaliseBorderDatasetId(bord_token, 'defacto_borders')
        }
      }
    }
    if (raw_bo) {
      let bm = parseCompoundMap(raw_bo)
      let sc = parseHexColourToken(bm.sc)
      if (sc)
        bord_ov.strokeColor = sc
      let sw = parseNumberToken(bm.sw, 0, 10)
      if (sw !== undefined)
        bord_ov.strokeWidth = sw
      let fo = parseNumberToken(bm.fo, 0, 1)
      if (fo !== undefined)
        bord_ov.fillOpacity = fo
      let ls = resolveUrlTokenToKey('border_line_styles', bm.ls) || bm.ls
      if (ls === 'solid' || ls === 'dashed' || ls === 'dotted')
        bord_ov.lineStyle = ls
      let bsa = parseBoolToken(bm.bsa)
      if (bsa !== undefined)
        bord_ov.borderStrokesAboveSettlements = bsa
      let ov = parseBoolToken(bm.ov)
      if (ov !== undefined)
        bord_ov.overlaysEnabled = ov
      let nl = parseBoolToken(bm.nl)
      if (nl !== undefined)
        bord_ov.showNationalLabels = nl
      let pnl = parseBoolToken(bm.pnl)
      if (pnl !== undefined)
        bord_ov.prefixedNationalLabels = pnl
      let nn = parseBoolToken(bm.nn)
      if (nn !== undefined)
        bord_ov.showNativeNames = nn

      let has_tier = false
      let tiers: UnifiedBorderTierConfig = { ...DEFAULT_UNIFIED_TIERS }
      let t0v = parseBoolToken(bm.t0v)
      if (t0v !== undefined) { tiers.adm0Visible = t0v; has_tier = true }
      let t0z = parseNumberToken(bm.t0z, 0, 18)
      if (t0z !== undefined) { tiers.adm0MinZoom = t0z; has_tier = true }
      let t1v = parseBoolToken(bm.t1v)
      if (t1v !== undefined) { tiers.adm1Visible = t1v; has_tier = true }
      let t1z = parseNumberToken(bm.t1z, 0, 18)
      if (t1z !== undefined) { tiers.adm1MinZoom = t1z; has_tier = true }
      let t2v = parseBoolToken(bm.t2v)
      if (t2v !== undefined) { tiers.adm2Visible = t2v; has_tier = true }
      let t2z = parseNumberToken(bm.t2z, 0, 18)
      if (t2z !== undefined) { tiers.adm2MinZoom = t2z; has_tier = true }
      let t3v = parseBoolToken(bm.t3v)
      if (t3v !== undefined) { tiers.adm3Visible = t3v; has_tier = true }
      let t3z = parseNumberToken(bm.t3z, 0, 18)
      if (t3z !== undefined) { tiers.adm3MinZoom = t3z; has_tier = true }
      if (has_tier)
        bord_ov.unifiedTiers = tiers
    }
    if (Object.keys(bord_ov).length > 0) {
      result.borders = bord_ov
      result.hasAnyState = true
    }
  }

  //7. Analytical overlays: bitmask `m=` + legacy `spike=` / `circle=` / `country=`
  let raw_m = params.get('m')
  let mode_mask: number | undefined = undefined
  if (raw_m !== null && /^\d+$/.test(raw_m.trim()))
    mode_mask = parseInt(raw_m.trim(), 10)

  let spike_on = (mode_mask !== undefined && (mode_mask & ANALYTICAL_BIT_SPIKE) !== 0)
    ? true
    : parseBoolToken(params.get('spike') || undefined)
  let raw_sp = params.get('sp')
  if (spike_on !== undefined || raw_sp !== null) {
    let hm_ov: Partial<HeightmapConfig> = {}
    if (spike_on !== undefined)
      hm_ov.enabled = spike_on
    if (raw_sp) {
      let spm = parseCompoundMap(raw_sp)
      let es = parseNumberToken(spm.es, 1000, 10000000)
      if (es !== undefined)
        hm_ov.elevationScale = es
      let op = parseNumberToken(spm.op, 0.05, 1.0)
      if (op !== undefined)
        hm_ov.opacity = op
      let obp = parseBoolToken(spm.obp)
      if (obp !== undefined)
        hm_ov.opacityByPercentile = obp
      let obps = parseNumberToken(spm.obps, 0, 10)
      if (obps !== undefined)
        hm_ov.opacityByPercentileStrength = obps
      let res = parseNumberToken(spm.res, 5, 120)
      if (res !== undefined)
        hm_ov.resolutionArcmin = Math.round(res)
      let hsm = decodeEnumToken('spike_scale_modes', spm.hsm, VALID_SPIKE_MODES)
      if (hsm)
        hm_ov.heightScaleMode = hsm as SpikeHeightScaleMode
      let bw = parseNumberToken(spm.bw, 0, 1)
      if (bw !== undefined)
        hm_ov.blendWeight = bw
    }
    if (Object.keys(hm_ov).length > 0) {
      result.heightmap = hm_ov
      result.hasAnyState = true
    }
  }

  let circle_on = (mode_mask !== undefined && (mode_mask & ANALYTICAL_BIT_CIRCLE) !== 0)
    ? true
    : parseBoolToken(params.get('circle') || undefined)
  let raw_ci = params.get('ci')
  if (circle_on !== undefined || raw_ci !== null) {
    let ci_ov: Partial<CircleOverlayConfig> = {}
    if (circle_on !== undefined)
      ci_ov.enabled = circle_on
    if (raw_ci) {
      let cim = parseCompoundMap(raw_ci)
      let pc = parseNumberToken(cim.pc, 0, 100)
      if (pc !== undefined)
        ci_ov.percentileCutoff = pc
      let br = parseNumberToken(cim.br, 0.1, 10)
      if (br !== undefined)
        ci_ov.baseRadius = br
      let sw = parseNumberToken(cim.sw, 1, 10)
      if (sw !== undefined)
        ci_ov.strokeWidth = sw
      let hw = parseNumberToken(cim.hw, 0, 10)
      if (hw !== undefined)
        ci_ov.haloWidth = hw
    }
    if (Object.keys(ci_ov).length > 0) {
      result.circleOverlay = ci_ov
      result.hasAnyState = true
    }
  }

  let country_on = (mode_mask !== undefined && (mode_mask & ANALYTICAL_BIT_COUNTRY) !== 0)
    ? true
    : parseBoolToken(params.get('country') || undefined)
  if (country_on !== undefined) {
    result.countriesMode = country_on
    result.hasAnyState = true
  }
  let raw_cs = params.get('cs')
  if (raw_cs) {
    let c_keys = raw_cs
      .split(',')
      .map((arg0_s) => {
        try {
          return decodeURIComponent(arg0_s).trim()
        } catch {
          return arg0_s.trim()
        }
      })
      .filter((arg0_s) => arg0_s.length > 0)
    if (c_keys.length > 0) {
      result.selectedCountryKeys = c_keys
      result.hasAnyState = true
    }
  }

  let og_on = (mode_mask !== undefined && (mode_mask & ANALYTICAL_BIT_OVERLAY_GRAPH) !== 0)
    ? true
    : parseBoolToken(params.get('overlay_graph') || undefined)
  let raw_og = params.get('og')
  if (og_on !== undefined || raw_og !== null) {
    let og_ov: NonNullable<ParsedUrlState['overlayGraph']> = {}
    if (og_on !== undefined)
      og_ov.enabled = og_on
    if (raw_og) {
      let ogm = parseCompoundMap(raw_og)
      let og_en = parseBoolToken(ogm.en)
      if (og_en !== undefined)
        og_ov.enabled = og_en
      if (ogm.bm === 'defacto' || ogm.bm === 'dejure')
        og_ov.borderMode = ogm.bm as OverlayGraphBorderMode
      if (ogm.rp)
        og_ov.regionPreset = normaliseOverlayGraphRegionPreset(ogm.rp)
      let sr = parseBoolToken(ogm.sr)
      if (sr !== undefined)
        og_ov.showStatisticalRegions = sr
      let lk = parseBoolToken(ogm.lk)
      if (lk !== undefined)
        og_ov.locked = lk
      if (ogm.ord === 'none') {
        og_ov.chartOrder = []
        og_ov.windows = []
      } else if (ogm.ord && ogm.ord.length >= 1 && ogm.ord.length <= 8) {
        let code_map: Record<string, OverlayGraphChartId> = {
          a: 'area',
          c: 'cities',
          e: 'economy',
          g: 'gini',
          p: 'population',
          s: 'sectors',
          v: 'events',
          y: 'pyramids',
        }
        let decoded: OverlayGraphChartId[] = []
        let seen_ord = new Set<string>()
        for (let k = 0; k < ogm.ord.length; k++) {
          let ch = ogm.ord[k]
          let mapped = code_map[ch]
          if (mapped && !seen_ord.has(mapped)) {
            seen_ord.add(mapped)
            decoded.push(mapped)
          }
        }
        if (decoded.length > 0)
          og_ov.chartOrder = decoded as OverlayGraphChartOrder
      }
      let ebw = parseNumberToken(ogm.ebw, 160, 1200)
      if (ebw !== undefined)
        og_ov.eventBoxWidthPx = Math.round(ebw)

      let counts_ov: Partial<OverlayGraphCountsConfig> = {}
      let c_nw = parseNumberToken(ogm.nw, 1, 50)
      if (c_nw !== undefined) counts_ov.nw = Math.round(c_nw)
      let c_sw = parseNumberToken(ogm.sw, 1, 50)
      if (c_sw !== undefined) counts_ov.sw = Math.round(c_sw)
      let c_ne = parseNumberToken(ogm.ne, 1, 50)
      if (c_ne !== undefined) counts_ov.ne = Math.round(c_ne)
      let c_se = parseNumberToken(ogm.se, 1, 50)
      if (c_se !== undefined) counts_ov.se = Math.round(c_se)
      let c_ar = parseNumberToken(ogm.ar, 1, 50)
      if (c_ar !== undefined) counts_ov.area = Math.round(c_ar)
      let c_py = parseNumberToken(ogm.py, 1, 15)
      if (c_py !== undefined) counts_ov.pyramids = Math.round(c_py)
      let c_sc = parseNumberToken(ogm.sc, 1, 15)
      if (c_sc !== undefined) counts_ov.sectors = Math.round(c_sc)
      if (Object.keys(counts_ov).length > 0)
        og_ov.counts = counts_ov

      let size_w = parseNumberToken(ogm.w, 180, 3840)
      let size_h = parseNumberToken(ogm.h, 140, 2000)
      if (size_w !== undefined || size_h !== undefined) {
        og_ov.size = {}
        if (size_w !== undefined) og_ov.size.width = Math.round(size_w)
        if (size_h !== undefined) og_ov.size.height = Math.round(size_h)
      }

      let pos_l = parseNumberToken(ogm.lx, 0, 4000)
      let pos_b = parseNumberToken(ogm.by, 0, 2500)
      if (pos_l !== undefined && pos_b !== undefined)
        og_ov.position = { bottom: Math.round(pos_b), left: Math.round(pos_l) }

      let app_ov: Partial<OverlayGraphAppearanceConfig> = {}
      if (ogm.fc === 'auto') app_ov.fontColour = 'auto'
      else {
        let fc_hex = parseHexColourToken(ogm.fc)
        if (fc_hex) app_ov.fontColour = fc_hex
      }
      if (ogm.fcm === 'polity' || ogm.fcm === 'constant')
        app_ov.fontColourMode = ogm.fcm as OverlayGraphFontColourMode
      let gwp = parseNumberToken(ogm.gw, 45, 85)
      if (gwp !== undefined) app_ov.graphWidthPct = Math.round(gwp)
      if (ogm.scm === 'polity' || ogm.scm === 'custom')
        app_ov.strokeColourMode = ogm.scm as OverlayGraphStrokeColourMode
      let csc_hex = parseHexColourToken(ogm.csc)
      if (csc_hex) app_ov.customStrokeColour = csc_hex
      if (ogm.ac === 'auto') app_ov.axisColour = 'auto'
      else {
        let ac_hex = parseHexColourToken(ogm.ac)
        if (ac_hex) app_ov.axisColour = ac_hex
      }
      if (ogm.gc === 'auto') app_ov.gridColour = 'auto'
      else {
        let gc_hex = parseHexColourToken(ogm.gc)
        if (gc_hex) app_ov.gridColour = gc_hex
      }
      let lw = parseNumberToken(ogm.lw, 0.5, 5.0)
      if (lw !== undefined) app_ov.lineWidth = lw
      let bo = parseNumberToken(ogm.bo, 0.1, 1.0)
      if (bo !== undefined) app_ov.barOpacity = bo
      let fs = parseNumberToken(ogm.fs, 0.7, 1.6)
      if (fs !== undefined) app_ov.fontScale = fs
      let bgo = parseNumberToken(ogm.bgo, 0, 0.95)
      if (bgo !== undefined) app_ov.backgroundOpacity = bgo
      let ebo = parseNumberToken(ogm.ebo, 0, 0.95)
      if (ebo !== undefined) app_ov.eventBoxBgOpacity = ebo
      let th = parseBoolToken(ogm.th)
      if (th !== undefined) app_ov.showTextHalo = th
      let gl = parseBoolToken(ogm.gl)
      if (gl !== undefined) app_ov.showGridlines = gl
      let wi = parseBoolToken(ogm.wi)
      if (wi !== undefined) app_ov.showWorldIndicators = wi
      if (ogm.wgm === 'always' || ogm.wgm === 'first_polities' || ogm.wgm === 'after_year' || ogm.wgm === 'off')
        app_ov.worldGdpMode = ogm.wgm as OverlayGraphWorldIndicatorMode
      let wga = parseNumberToken(ogm.wga, -10000, 9999)
      if (wga !== undefined) app_ov.worldGdpAfterYear = Math.round(wga)
      if (ogm.wpm === 'always' || ogm.wpm === 'first_polities' || ogm.wpm === 'after_year' || ogm.wpm === 'off')
        app_ov.worldPopMode = ogm.wpm as OverlayGraphWorldIndicatorMode
      let wpa = parseNumberToken(ogm.wpa, -10000, 9999)
      if (wpa !== undefined) app_ov.worldPopAfterYear = Math.round(wpa)
      let wis = parseNumberToken(ogm.wis, 1.0, 2.4)
      if (wis !== undefined) app_ov.worldIndicatorScale = wis
      if (ogm.tw === 'auto' || ogm.tw === '50' || ogm.tw === '100' || ogm.tw === '250' || ogm.tw === '500' || ogm.tw === 'all')
        app_ov.timeWindow = ogm.tw as OverlayGraphTimeWindow
      if (ogm.ys === 'linear' || ogm.ys === 'log')
        app_ov.yScale = ogm.ys as OverlayGraphScaleMode
      if (ogm.gs === 'gdp_rank' || ogm.gs === 'gini_desc')
        app_ov.giniSortMode = ogm.gs as OverlayGraphGiniSortMode
      if (Object.keys(app_ov).length > 0)
        og_ov.appearance = app_ov
    }
    if (Object.keys(og_ov).length > 0) {
      result.overlayGraph = og_ov
      result.hasAnyState = true
    }
  }

  //8. Visualisation overrides (`vi=` or legacy `vis=`)
  let raw_vis = params.get('vi') || params.get('vis')
  if (raw_vis) {
    let vm = parseCompoundMap(raw_vis)
    let vis_ov: UrlVisualisationOverride = {}
    let op = parseNumberToken(vm.op, 0.05, 1.0)
    if (op !== undefined)
      vis_ov.opacity = op
    let pal = decodeEnumToken('palettes', vm.pal, VALID_PALETTES)
    if (pal)
      vis_ov.colorPalette = pal as ColorPalette
    let inv = parseBoolToken(vm.inv)
    if (inv !== undefined)
      vis_ov.invertPalette = inv
    let clip = parseBoolToken(vm.clip)
    if (clip !== undefined)
      vis_ov.clipMax = clip
    let sc = resolveUrlTokenToKey('scale_types', vm.sc) || vm.sc
    if (sc === 'linear' || sc === 'pseudo-log')
      vis_ov.scaleType = sc as ScaleType
    let sig = parseNumberToken(vm.sig, 0.0001, 100000000)
    if (sig !== undefined)
      vis_ov.logSigma = sig
    let bm = decodeEnumToken('bounds_modes', vm.bm, VALID_BOUNDS_MODES)
    if (bm)
      vis_ov.boundsMode = bm as BoundsMode
    if (vm.min !== undefined && vm.min !== '' && Number.isFinite(parseFloat(vm.min)))
      vis_ov.minValOverride = vm.min
    if (vm.max !== undefined && vm.max !== '' && Number.isFinite(parseFloat(vm.max)))
      vis_ov.maxValOverride = vm.max
    if (vm.pct) {
      let norm_pct = normaliseNumberListString(vm.pct)
      if (norm_pct)
        vis_ov.percentileList = norm_pct.split(',').join(', ')
    }
    if (vm.abs) {
      let norm_abs = normaliseNumberListString(vm.abs)
      if (norm_abs)
        vis_ov.absoluteBreaks = norm_abs.split(',').join(', ')
    }
    let snap = parseBoolToken(vm.snap)
    if (snap !== undefined)
      vis_ov.snapToKeyframes = snap

    if (Object.keys(vis_ov).length > 0) {
      result.visualisation = vis_ov
      result.hasAnyState = true
    }
  }

  //9. Binning (`bn=` or legacy `bin=`)
  let raw_bin = params.get('bn') || params.get('bin')
  if (raw_bin) {
    let bin_match = raw_bin.match(/^(\d+)x(\d+)(?::([a-z0-9]+))?$/i)
    if (bin_match) {
      let bw = Math.max(60, Math.min(4320, parseInt(bin_match[1], 10)))
      let bh = Math.max(30, Math.min(2160, parseInt(bin_match[2], 10)))
      let raw_m_tok = bin_match[3] || '0'
      let resolved_m = decodeEnumToken('downsample_methods', raw_m_tok, VALID_DOWNSAMPLE_METHODS)
      let bmethod: DownsampleMethod = (resolved_m as DownsampleMethod) || 'average'
      result.binning = { enabled: true, height: bh, method: bmethod, width: bw }
      result.hasAnyState = true
    }
  }

  //10. Map display settings (`dp=` or legacy `disp=` / `legend_position=`)
  let disp_ov: UrlDisplayOverride = {}
  let raw_disp = params.get('dp') || params.get('disp')
  if (raw_disp) {
    let dm = parseCompoundMap(raw_disp)
    let bm = decodeEnumToken('basemaps', dm.bm, VALID_BASEMAPS)
    if (bm)
      disp_ov.basemap = bm
    let grat = parseBoolToken(dm.grat)
    if (grat !== undefined)
      disp_ov.showGraticule = grat
    if (dm.leg) {
      let resolved_leg = resolveUrlTokenToKey('legend_positions', dm.leg) || dm.leg.replace('centre', 'center')
      if (VALID_LEGEND_POSITIONS.has(resolved_leg))
        disp_ov.legendPosition = resolved_leg as LegendPosition
    }
    let lm = parseBoolToken(dm.lm)
    if (lm !== undefined)
      disp_ov.lightMode = lm
    let tip = parseBoolToken(dm.tip)
    if (tip !== undefined)
      disp_ov.showTooltips = tip
    let ui = parseBoolToken(dm.ui)
    if (ui !== undefined)
      disp_ov.uiVisible = ui
  }

  let legacy_leg = params.get('legend_position')
  if (legacy_leg && !disp_ov.legendPosition) {
    let norm_leg = legacy_leg.replace('centre', 'center')
    if (VALID_LEGEND_POSITIONS.has(norm_leg))
      disp_ov.legendPosition = norm_leg as LegendPosition
  }

  if (Object.keys(disp_ov).length > 0) {
    result.display = disp_ov
    result.hasAnyState = true
  }

  //Return statement
  return result
}
