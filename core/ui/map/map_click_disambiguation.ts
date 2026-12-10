import {
  CountryFeature,
  getFeatureEntityName,
  isPointInGeometry,
} from '@framework/geopng/polygon_binning.ts'
import type { CityPoint } from '@framework/geopng/types.ts'
import type { WorkerPickTable } from '@framework/stadester/stadester.worker.ts'
import type { HistoricalBorderFeature } from '@server/AtlasBordersService'
import {
  isPointInBinaryFeature,
  materializeBinaryFeature,
  resolvePickedBinaryBorderFeature,
  type SubadminBinarySlice,
} from '@framework/atlas/dvsb_format.ts'
import { resolvePickedCity } from './deck_stadester_layers.ts'
import { getCountryFeaturePanelKey } from './use_floating_info_panels'

export type MapDisambiguationCandidate =
  | {
    categoryLabel: string
    city: CityPoint
    coord: [number, number] | null
    displayName: string
    icon: string
    id: string
    kind: 'city'
    population: number
    sortOrder: number
  }
  | {
    categoryLabel: string
    coord: [number, number] | null
    displayName: string
    feature: HistoricalBorderFeature
    icon: string
    id: string
    kind: 'country'
    sortOrder: number
  }
  | {
    categoryLabel: string
    coord: [number, number] | null
    displayName: string
    feature: any
    icon: string
    id: string
    kind: 'rsna'
    sortOrder: number
    territoryId: string
  }

export interface MapDisambiguationState {
  anchorCoord: [number, number] | null
  anchorScreen: { x: number; y: number }
  candidates: MapDisambiguationCandidate[]
}

export interface CollectMapClickCandidatesOptions {
  click_info: any
  click_lat: number | null
  click_lng: number | null
  countries_mode?: boolean
  country_features: CountryFeature[]
  custom_vector_features: CountryFeature[]
  custom_vector_visible: boolean
  deck_ref: React.RefObject<any>
  drawn_polygon_feature?: CountryFeature | null
  effective_country_features: CountryFeature[]
  has_valid_geo: boolean
  historical_borders_binary?: SubadminBinarySlice
  historical_borders_dataset?: string
  historical_borders_features?: any[]
  is_historical_borders_active: boolean
  is_mobile: boolean
  is_rsna_active: boolean
  is_subadmin_borders_active: boolean
  pick_radius: number
  rsna_features: any[]
  screen_x: number | undefined
  screen_y: number | undefined
  stadester_enabled: boolean
  stadester_pick_table?: WorkerPickTable
  stadester_points?: any[]
  t: any
  unified_tiers?: {
    adm0Visible?: boolean
    adm1Visible?: boolean
    adm2Visible?: boolean
    adm3Visible?: boolean
  }
}

/**
 * Resolves city coordinates [lon, lat] when present on a CityPoint object.
 *
 * @param {any} arg0_city
 *
 * @returns {[number, number] | null}
 */
function resolveCityCoord (arg0_city: any): [number, number] | null {
  if (!arg0_city)
    return null
  let raw = arg0_city.rawCoords
  let coords = arg0_city.coords
  if (raw && Number.isFinite(raw[0]) && Number.isFinite(raw[1]))
    return [raw[0], raw[1]]
  if (coords && Number.isFinite(coords[0]) && Number.isFinite(coords[1])) {
    if (Math.abs(coords[0]) > 90 && Math.abs(coords[1]) <= 90)
      return [coords[0], coords[1]]
    return [coords[1], coords[0]]
  }
  return null
}


/**
 * Tests geographic [lng, lat] point containment with fast bounding-box precheck.
 *
 * @param {number} arg0_lng
 * @param {number} arg1_lat
 * @param {any} arg2_feat
 *
 * @returns {boolean}
 */
function featureContainsLngLat (arg0_lng: number, arg1_lat: number, arg2_feat: any): boolean {
  let feat = arg2_feat
  if (!feat || !feat.geometry)
    return false
  let g_type = feat.geometry.type
  if (g_type !== 'Polygon' && g_type !== 'MultiPolygon')
    return false
  if (Array.isArray(feat.bbox) && feat.bbox.length >= 4) {
    let [min_x, min_y, max_x, max_y] = feat.bbox
    if (arg0_lng < min_x || arg0_lng > max_x || arg1_lat < min_y || arg1_lat > max_y)
      return false
  }
  return isPointInGeometry(arg0_lng, arg1_lat, feat.geometry)
}


/**
 * Resolves human-readable category suffix for an rSNA areal mask corpus.
 *
 * @param {any} arg0_feat
 * @param {any} arg1_t
 *
 * @returns {string}
 */
function resolveRsnaCategoryLabel (arg0_feat: any, arg1_t: any): string {
  let corpus = arg0_feat?.properties?.corpus
  if (corpus === 'gc')
    return arg1_t?.rsna?.globalCollaboratory || 'Global Collaboratory'
  if (corpus === 'brm')
    return arg1_t?.rsna?.brMitchell || 'BR Mitchell'
  if (corpus === 'wid')
    return arg1_t?.rsna?.wid || 'WID'
  let raw_lbl = arg0_feat?.properties?.mask_source_label
  if (typeof raw_lbl === 'string' && raw_lbl.trim())
    return raw_lbl.replace(/\s*Areal Mask$/i, '').trim()
  return 'rSNA'
}


/**
 * Resolves category label, sort priority, and layer type tag for a country, historical polity,
 * or subadmin polygon. Uses `flag` icon to match HistoricalBorderDetailsPanel headers.
 *
 * @param {any} arg0_feat
 * @param {boolean} arg1_is_hist
 * @param {boolean} arg2_is_subadmin
 * @param {any} arg3_t
 *
 * @returns {{ categoryLabel: string; icon: string; sortOrder: number; typeTag: string }}
 */
function resolveBorderCandidateMeta (
  arg0_feat: any,
  arg1_is_hist: boolean,
  arg2_is_subadmin: boolean,
  arg3_t: any
): { categoryLabel: string; icon: string; sortOrder: number; typeTag: string } {
  let props = arg0_feat?.properties || {}
  if (props.is_drawn) {
    return {
      categoryLabel: arg3_t?.mapPanels?.disambiguation?.drawnPolygon || 'Drawn Region',
      icon: 'flag',
      sortOrder: 6,
      typeTag: 'drawn',
    }
  }
  if (props.is_custom) {
    return {
      categoryLabel: arg3_t?.mapPanels?.disambiguation?.customLayer || 'Custom Layer',
      icon: 'flag',
      sortOrder: 5,
      typeTag: 'custom',
    }
  }
  if (props.is_iso3_mask) {
    return {
      categoryLabel: arg3_t?.mapPanels?.disambiguation?.mask || 'Mask',
      icon: 'flag',
      sortOrder: 0,
      typeTag: 'mask',
    }
  }
  let adm_lvl = props.adm_level !== undefined ? Number(props.adm_level) : NaN
  if (adm_lvl === 3 || /^adm3_/.test(String(arg0_feat?.id || ''))) {
    return { categoryLabel: 'ADM3', icon: 'flag', sortOrder: 3, typeTag: 'adm' }
  }
  if (adm_lvl === 2 || /^adm2_/.test(String(arg0_feat?.id || ''))) {
    return { categoryLabel: 'ADM2', icon: 'flag', sortOrder: 2, typeTag: 'adm' }
  }
  if (adm_lvl === 1 || /^adm1_/.test(String(arg0_feat?.id || ''))) {
    return { categoryLabel: 'ADM1', icon: 'flag', sortOrder: 1, typeTag: 'adm' }
  }
  if (adm_lvl === 0) {
    return {
      categoryLabel: arg3_t?.mapPanels?.disambiguation?.polity || 'Polity',
      icon: 'flag',
      sortOrder: 0,
      typeTag: 'border',
    }
  }
  let is_hist_entity = Boolean(
    (arg1_is_hist && !arg2_is_subadmin) ||
    props.keyframes !== undefined ||
    props.gwcode !== undefined ||
    props.is_historical
  )
  if (is_hist_entity) {
    return {
      categoryLabel: arg3_t?.mapPanels?.disambiguation?.polity || 'Polity',
      icon: 'flag',
      sortOrder: 0,
      typeTag: 'border',
    }
  }
  return {
    categoryLabel: arg3_t?.mapPanels?.disambiguation?.mask || 'Mask',
    icon: 'flag',
    sortOrder: 0,
    typeTag: 'mask',
  }
}


/**
 * Collects every clickable entity (Stadestér cities, rSNA masks, subadmins, historical polities,
 * countries, custom vectors, drawn regions) overlapping at the click/tap position.
 *
 * @param {CollectMapClickCandidatesOptions} arg0_options
 *
 * @returns {MapDisambiguationCandidate[]}
 */
export function collectMapClickCandidates (
  arg0_options: CollectMapClickCandidatesOptions
): MapDisambiguationCandidate[] {
  //Convert from parameters
  let opts = arg0_options
  let click_info = opts.click_info
  let click_lat = opts.click_lat
  let click_lng = opts.click_lng
  let has_geo = Boolean(opts.has_valid_geo && click_lng !== null && click_lat !== null && Number.isFinite(click_lng) && Number.isFinite(click_lat))
  let t = opts.t

  //Declare local instance variables
  let candidates: MapDisambiguationCandidate[] = []
  let seen_keys = new Set<string>()
  let picked_hits: any[] = []
  let geo_coord: [number, number] | null = has_geo ? [click_lng!, click_lat!] : null

  //Query Deck.gl multi-pick buffer at pointer coordinates for point markers, labels, and vector fills
  let deck_inst = opts.deck_ref.current?.deck || opts.deck_ref.current
  if (
    deck_inst &&
    typeof deck_inst.pickMultipleObjects === 'function' &&
    opts.screen_x !== undefined &&
    opts.screen_y !== undefined &&
    Number.isFinite(opts.screen_x) &&
    Number.isFinite(opts.screen_y)
  ) {
    try {
      let multi_radius = opts.is_mobile
        ? Math.min(Math.max(opts.pick_radius, 8), 10)
        : Math.max(opts.pick_radius, 3)
      let multi = deck_inst.pickMultipleObjects({
        depth: 24,
        radius: multi_radius,
        x: opts.screen_x,
        y: opts.screen_y,
      })
      if (Array.isArray(multi))
        picked_hits = multi
    } catch {
      //Ignore Deck.gl pickMultipleObjects errors under WebGL context transitions
    }
  }
  if (click_info && (click_info.object || (click_info.index !== undefined && click_info.index >= 0)))
    picked_hits.push(click_info)

  //1. Collect Stadestér cities and city labels
  if (opts.stadester_enabled) {
    for (let i = 0; i < picked_hits.length; i++) {
      let hit = picked_hits[i]
      let lid = String(hit?.layer?.id || '')
      let is_city_hit = lid.includes('stadester-cities') || lid.includes('stadester-labels') || Boolean(hit?.object && (hit.object.coords || hit.object.rawCoords))
      if (!is_city_hit)
        continue
      let city_obj = hit.object || resolvePickedCity(hit.index, opts.stadester_points || [], opts.stadester_pick_table)
      if (!city_obj)
        continue
      let c_key = String(city_obj.key || city_obj.id || '')
      if (!c_key)
        continue
      let dedup_id = `city:${c_key}`
      if (seen_keys.has(dedup_id))
        continue
      seen_keys.add(dedup_id)
      let raw_city_name = String(city_obj.name || city_obj.shortName || c_key).split(';')[0].trim()
      let display_name = raw_city_name || String(city_obj.shortName || c_key).trim()
      let c_coord: [number, number] | null = resolveCityCoord(city_obj) || (
        Array.isArray(hit.coordinate) && Number.isFinite(hit.coordinate[0]) && Number.isFinite(hit.coordinate[1])
          ? [hit.coordinate[0], hit.coordinate[1]]
          : geo_coord
      )
      candidates.push({
        categoryLabel: t?.mapPanels?.cityDetails?.settlement || 'Settlement',
        city: city_obj,
        coord: c_coord,
        displayName: display_name,
        icon: 'location_city',
        id: dedup_id,
        kind: 'city',
        population: Number(city_obj.population) || 0,
        sortOrder: 7,
      })
    }
  }

  //Helper to register rSNA candidate uniquely
  let pushRsnaCandidate = function (arg0_feat: any, arg1_coord: [number, number] | null) {
    let feat = arg0_feat?.raw_feature || arg0_feat
    if (!feat)
      return
    let tid = String(feat.id || feat.properties?.id || '').trim()
    if (!tid)
      return
    let dedup_id = `rsna:${tid}`
    if (seen_keys.has(dedup_id))
      return
    seen_keys.add(dedup_id)
    let display_name = String(feat.properties?.name || tid).trim()
    let cat_lbl = resolveRsnaCategoryLabel(feat, t)
    let fallback_centroid = Array.isArray(feat.properties?.centroid) ? [feat.properties.centroid[0], feat.properties.centroid[1]] as [number, number] : null
    candidates.push({
      categoryLabel: cat_lbl,
      coord: arg1_coord || fallback_centroid || geo_coord,
      displayName: display_name,
      feature: feat,
      icon: 'texture',
      id: dedup_id,
      kind: 'rsna',
      sortOrder: 4,
      territoryId: tid,
    })
  }

  //2. Collect rSNA masks (GPU hits + exact geometric containment across all stacked polygons)
  if (opts.is_rsna_active) {
    for (let i = 0; i < picked_hits.length; i++) {
      let hit = picked_hits[i]
      let lid = String(hit?.layer?.id || '')
      if (lid.startsWith('rsna-') || hit?.object?.properties?.is_rsna) {
        let h_coord: [number, number] | null = Array.isArray(hit.coordinate) && Number.isFinite(hit.coordinate[0]) && Number.isFinite(hit.coordinate[1])
          ? [hit.coordinate[0], hit.coordinate[1]]
          : geo_coord
        pushRsnaCandidate(hit.object, h_coord)
      }
    }
    if (has_geo && opts.rsna_features.length > 0) {
      for (let i = 0; i < opts.rsna_features.length; i++) {
        let feat = opts.rsna_features[i]
        if (featureContainsLngLat(click_lng!, click_lat!, feat))
          pushRsnaCandidate(feat, geo_coord)
      }
    }
  }

  //Helper to register border / country / subadmin / custom / drawn candidate uniquely
  let pushBorderCandidate = function (arg0_feat: any, arg1_coord: [number, number] | null) {
    let feat = (arg0_feat?.raw_feature || arg0_feat) as HistoricalBorderFeature
    if (!feat)
      return
    let f_key = getCountryFeaturePanelKey(feat)
    let meta = resolveBorderCandidateMeta(feat, opts.is_historical_borders_active, opts.is_subadmin_borders_active, t)
    let adm_tag = feat.properties?.adm_level !== undefined ? `:adm${feat.properties.adm_level}` : ''
    let dedup_id = `country:${meta.typeTag}:${adm_tag}:${f_key}`
    if (seen_keys.has(dedup_id))
      return
    seen_keys.add(dedup_id)
    let fallback_name = meta.categoryLabel
    let display_name = String(getFeatureEntityName(feat, fallback_name)).trim()
    candidates.push({
      categoryLabel: meta.categoryLabel,
      coord: arg1_coord || geo_coord,
      displayName: display_name,
      feature: feat,
      icon: meta.icon,
      id: dedup_id,
      kind: 'country',
      sortOrder: meta.sortOrder,
    })
  }

  //3. Collect custom vector features & user-drawn measurement polygon
  if (opts.custom_vector_visible && opts.custom_vector_features.length > 0) {
    for (let i = 0; i < picked_hits.length; i++) {
      let hit = picked_hits[i]
      if (String(hit?.layer?.id || '').includes('custom-vector') && hit.object)
        pushBorderCandidate(hit.object, geo_coord)
    }
    if (has_geo) {
      for (let i = 0; i < opts.custom_vector_features.length; i++) {
        if (featureContainsLngLat(click_lng!, click_lat!, opts.custom_vector_features[i]))
          pushBorderCandidate(opts.custom_vector_features[i], geo_coord)
      }
    }
  }

  if (opts.drawn_polygon_feature) {
    let drawn_hit = picked_hits.some((arg0_h) => String(arg0_h?.layer?.id || '').includes('drawn-polygon'))
    if (drawn_hit || (has_geo && featureContainsLngLat(click_lng!, click_lat!, opts.drawn_polygon_feature)))
      pushBorderCandidate(opts.drawn_polygon_feature, geo_coord)
  }

  //4. Collect historical borders, subadmin tiers, and modern countries (overlaid with rSNA when active)
  let should_collect_borders = !opts.is_rsna_active || opts.is_historical_borders_active || Boolean(opts.countries_mode)
  if (should_collect_borders) {
    for (let i = 0; i < picked_hits.length; i++) {
      let hit = picked_hits[i]
      let lid = String(hit?.layer?.id || '')
      if (
        lid.includes('historical-borders') ||
        (hit?.object && (
          hit.object.properties?.gwcode !== undefined ||
          hit.object.properties?.keyframes !== undefined ||
          hit.object.properties?.adm_level !== undefined
        ))
      ) {
        let h_coord: [number, number] | null = Array.isArray(hit.coordinate) && Number.isFinite(hit.coordinate[0]) && Number.isFinite(hit.coordinate[1])
          ? [hit.coordinate[0], hit.coordinate[1]]
          : geo_coord
        let bin_feat = (lid.includes('historical-borders') && opts.historical_borders_binary)
          ? resolvePickedBinaryBorderFeature({ ...hit, layer: hit.layer }, opts.historical_borders_binary)
          : null
        if (bin_feat)
          pushBorderCandidate(bin_feat, h_coord)
        else if (hit.object && hit.object.feature_idx === undefined)
          pushBorderCandidate(hit.object, h_coord)
      }
    }

    if (has_geo) {
      if (opts.is_subadmin_borders_active && opts.historical_borders_binary && opts.historical_borders_binary.feature_count > 0) {
        let slice = opts.historical_borders_binary
        let is_unified = opts.historical_borders_dataset === 'adm_unified_borders' || opts.historical_borders_dataset === 'subadmin_borders'
        let tiers = opts.unified_tiers
        for (let i = 0; i < slice.feature_count; i++) {
          let lvl = slice.feature_adm_levels[i]
          if (is_unified && tiers) {
            if (lvl === 0 && tiers.adm0Visible === false) continue
            if (lvl === 3 && tiers.adm3Visible === false) continue
            if (lvl === 2 && tiers.adm2Visible === false) continue
            if (lvl === 1 && tiers.adm1Visible === false) continue
          }
          if (isPointInBinaryFeature(slice, i, click_lng!, click_lat!)) {
            let feat = materializeBinaryFeature(slice, i)
            if (feat)
              pushBorderCandidate(feat, geo_coord)
          }
        }
        if ((opts.countries_mode || candidates.filter((arg0_c) => arg0_c.kind === 'country').length === 0) && opts.country_features.length > 0) {
          for (let i = 0; i < opts.country_features.length; i++) {
            if (featureContainsLngLat(click_lng!, click_lat!, opts.country_features[i]))
              pushBorderCandidate(opts.country_features[i], geo_coord)
          }
        }
      } else if (opts.is_subadmin_borders_active && opts.historical_borders_features && opts.historical_borders_features.length > 0) {
        let is_unified = opts.historical_borders_dataset === 'adm_unified_borders'
        let tiers = opts.unified_tiers
        for (let i = 0; i < opts.historical_borders_features.length; i++) {
          let feat = opts.historical_borders_features[i]
          if (is_unified && tiers) {
            let raw_lvl = feat?.properties?.adm_level
            let lvl = raw_lvl !== undefined ? Number(raw_lvl) : (feat?.properties?.is_subadmin ? 1 : 0)
            if (lvl === 0 && tiers.adm0Visible === false) continue
            if (lvl === 3 && tiers.adm3Visible === false) continue
            if (lvl === 2 && tiers.adm2Visible === false) continue
            if (lvl === 1 && tiers.adm1Visible === false) continue
          }
          if (featureContainsLngLat(click_lng!, click_lat!, feat))
            pushBorderCandidate(feat, geo_coord)
        }
        if ((opts.countries_mode || candidates.filter((arg0_c) => arg0_c.kind === 'country').length === 0) && opts.country_features.length > 0) {
          for (let i = 0; i < opts.country_features.length; i++) {
            if (featureContainsLngLat(click_lng!, click_lat!, opts.country_features[i]))
              pushBorderCandidate(opts.country_features[i], geo_coord)
          }
        }
      } else {
        let target_countries = opts.effective_country_features.length > 0 ? opts.effective_country_features : opts.country_features
        for (let i = 0; i < target_countries.length; i++) {
          if (featureContainsLngLat(click_lng!, click_lat!, target_countries[i]))
            pushBorderCandidate(target_countries[i], geo_coord)
        }
      }
    }
  }

  //5. Disambiguate rare duplicate rSNA labels sharing the exact same display name & corpus
  let rsna_label_counts = new Map<string, number>()
  for (let i = 0; i < candidates.length; i++) {
    let cand = candidates[i]
    if (cand.kind === 'rsna') {
      let lbl_key = `${cand.displayName}::${cand.categoryLabel}`
      rsna_label_counts.set(lbl_key, (rsna_label_counts.get(lbl_key) || 0) + 1)
    }
  }
  for (let i = 0; i < candidates.length; i++) {
    let cand = candidates[i]
    if (cand.kind === 'rsna') {
      let lbl_key = `${cand.displayName}::${cand.categoryLabel}`
      if ((rsna_label_counts.get(lbl_key) || 0) > 1) {
        let env = Array.isArray(cand.feature?.properties?.effective_envelope)
          ? cand.feature.properties.effective_envelope
          : cand.feature?.properties?.data_year_domain
        if (Array.isArray(env) && env.length >= 2)
          cand.categoryLabel = `${cand.categoryLabel}, ${env[0]}-${env[1]}`
      }
    }
  }

  //6. Sort candidates from major to lesser: Polity -> ADM1..ADM3 -> rSNA Mask -> Custom/Drawn -> Settlement (largest first)
  candidates.sort((arg0_a, arg1_b) => {
    if (arg0_a.sortOrder !== arg1_b.sortOrder)
      return arg0_a.sortOrder - arg1_b.sortOrder
    if (arg0_a.kind === 'city' && arg1_b.kind === 'city')
      return arg1_b.population - arg0_a.population
    let name_cmp = arg0_a.displayName.localeCompare(arg1_b.displayName)
    if (name_cmp !== 0)
      return name_cmp
    return arg0_a.categoryLabel.localeCompare(arg1_b.categoryLabel)
  })

  //Return statement
  return candidates
}
