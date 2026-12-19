import {
  CountryFeature,
  getFeatureEntityName,
} from '@framework/geopng/polygon_binning.ts'
import type { CityPoint, ProjectionType } from '@framework/geopng/types.ts'
import type { WorkerBinaryAttributes, WorkerPickTable } from '@framework/stadester/stadester.worker.ts'
import type { HistoricalBorderFeature } from '@server/AtlasBordersService'
import {
  materializeBinaryFeature,
  resolvePickedBinaryBorderFeature,
  type SubadminBinarySlice,
} from '@framework/atlas/dvsb_format.ts'
import { pickBinarySliceAtLngLat } from '@framework/atlas/binary_slice_spatial_index.ts'
import { resolvePickedCity } from './deck_stadester_layers.ts'
import { getCountryFeaturePanelKey } from './use_floating_info_panels'
import {
  type GeoSamplePoint,
  buildTouchGeoSamples,
  collectNearbyStadesterCities,
  computeGeoSamplesBBox,
  featureContainsLngLat,
  findFirstMatchingGeoSample,
  isIso3MaskFeature,
  resolveBorderCandidateMeta,
  resolveCityCoord,
  resolveCityScreenDistPx,
  resolveRsnaCategoryLabel,
} from './map_click_disambiguation_helpers.ts'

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
  border_disambiguation_radius?: number
  click_info: any
  click_lat: number | null
  click_lng: number | null
  countries_mode?: boolean
  country_features: CountryFeature[]
  custom_vector_features: CountryFeature[]
  custom_vector_visible: boolean
  deck_ref: React.RefObject<any>
  disambiguation_radius?: number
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
  is_touch_tap?: boolean
  pick_radius: number
  projection?: ProjectionType
  rsna_features: any[]
  screen_x: number | undefined
  screen_y: number | undefined
  stadester_binary_attributes?: WorkerBinaryAttributes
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
 * Collects every clickable entity (Stadestér cities, rSNA masks, subadmins, historical polities,
 * custom vectors, drawn regions, and multi-entity ISO3 masks) overlapping at the click/tap position.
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
  let all_gpu_hits: any[]
  let allow_direct_iso3_mask: boolean
  let border_radius: number
  let candidate_dist_map = new Map<string, number>()
  let candidates: MapDisambiguationCandidate[] = []
  let deck_inst: any
  let disambiguation_radius: number
  let geo_coord: [number, number] | null = has_geo ? [click_lng!, click_lat!] : null
  let geo_samples: GeoSamplePoint[]
  let has_screen = Boolean(
    opts.screen_x !== undefined &&
    opts.screen_y !== undefined &&
    Number.isFinite(opts.screen_x) &&
    Number.isFinite(opts.screen_y)
  )
  let is_touch_tap = Boolean(opts.is_touch_tap ?? opts.is_mobile)
  let non_mask_count: number
  let offcenter_tier_counts = new Map<number, number>()
  let picked_hits: any[] = []
  let region_hits: any[] = []
  let samples_bbox: [number, number, number, number] | null
  let seen_keys = new Set<string>()
  let should_attach_iso3_mask: boolean
  let should_collect_borders: boolean
  let vp: any = null

  //Function body
  if (is_touch_tap) {
    disambiguation_radius = Math.max(opts.disambiguation_radius ?? 0, opts.pick_radius, 28)
    border_radius = Math.max(0, opts.border_disambiguation_radius ?? 18)
  } else {
    disambiguation_radius = Math.max(opts.disambiguation_radius ?? 0, opts.pick_radius, 3)
    border_radius = 0
  }

  deck_inst = opts.deck_ref.current?.deck || opts.deck_ref.current
  if (deck_inst && typeof deck_inst.getViewports === 'function')
    vp = deck_inst.getViewports()[0] || null

  if (!is_touch_tap && deck_inst && has_screen && typeof deck_inst.pickMultipleObjects === 'function') {
    try {
      let multi = deck_inst.pickMultipleObjects({
        depth: 24,
        radius: disambiguation_radius,
        x: opts.screen_x,
        y: opts.screen_y,
      })
      if (Array.isArray(multi))
        picked_hits = multi
    } catch {
      //Ignore Deck.gl pickMultipleObjects errors under WebGL context transitions
    }
  }
  if (is_touch_tap && deck_inst && has_screen && typeof deck_inst.pickObjects === 'function') {
    try {
      let vp_w = Math.max(1, Math.round(vp?.width || deck_inst.width || 1280))
      let vp_h = Math.max(1, Math.round(vp?.height || deck_inst.height || 800))
      let box_x0 = Math.max(0, Math.floor(opts.screen_x! - disambiguation_radius))
      let box_y0 = Math.max(0, Math.floor(opts.screen_y! - disambiguation_radius))
      let box_x1 = Math.min(vp_w, Math.ceil(opts.screen_x! + disambiguation_radius))
      let box_y1 = Math.min(vp_h, Math.ceil(opts.screen_y! + disambiguation_radius))
      let visible_hits = deck_inst.pickObjects({
        height: Math.max(1, box_y1 - box_y0),
        width: Math.max(1, box_x1 - box_x0),
        x: box_x0,
        y: box_y0,
      })
      if (Array.isArray(visible_hits))
        region_hits = visible_hits
    } catch {
      //Ignore Deck.gl pickObjects errors under WebGL context transitions
    }
  }
  if (click_info && (click_info.object || (click_info.index !== undefined && click_info.index >= 0)))
    picked_hits.push(click_info)

  let recordDist = function (arg0_key: string, arg1_dist_px: number) {
    let prev = candidate_dist_map.get(arg0_key)
    if (prev === undefined || arg1_dist_px < prev)
      candidate_dist_map.set(arg0_key, arg1_dist_px)
  }

  let canPushWithOffcenterCap = function (arg0_sort_order: number, arg1_dist_px: number): boolean {
    if (arg1_dist_px <= 0)
      return true
    let count = offcenter_tier_counts.get(arg0_sort_order) || 0
    if (count >= 4)
      return false
    offcenter_tier_counts.set(arg0_sort_order, count + 1)
    return true
  }

  //1. Collect Stadestér cities and city labels within click/tap radius
  if (opts.stadester_enabled) {
    let city_records: Array<{ candidate: Extract<MapDisambiguationCandidate, { kind: 'city' }>; edge_dist: number }> = []
    let city_record_map = new Map<string, number>()

    let registerCityCandidate = function (
      arg0_city: any,
      arg1_coord: [number, number] | null,
      arg2_edge_dist: number
    ) {
      if (!arg0_city)
        return
      let c_key = String(arg0_city.key || arg0_city.id || '')
      if (!c_key)
        return
      let dedup_id = `city:${c_key}`
      let existing_idx = city_record_map.get(dedup_id)
      if (existing_idx !== undefined) {
        if (arg2_edge_dist < city_records[existing_idx].edge_dist)
          city_records[existing_idx].edge_dist = arg2_edge_dist
        return
      }
      let raw_city_name = String(arg0_city.name || arg0_city.shortName || c_key).split(';')[0].trim()
      let display_name = raw_city_name || String(arg0_city.shortName || c_key).trim()
      city_record_map.set(dedup_id, city_records.length)
      city_records.push({
        candidate: {
          categoryLabel: t?.mapPanels?.cityDetails?.settlement || 'Settlement',
          city: arg0_city,
          coord: resolveCityCoord(arg0_city) || arg1_coord || geo_coord,
          displayName: display_name,
          icon: 'location_city',
          id: dedup_id,
          kind: 'city',
          population: Number(arg0_city.population) || 0,
          sortOrder: 8,
        },
        edge_dist: arg2_edge_dist,
      })
    }

    let collectCitiesFromHits = function (arg0_hits: any[], arg1_from_region_box: boolean) {
      for (let i = 0; i < arg0_hits.length; i++) {
        let hit = arg0_hits[i]
        let lid = String(hit?.layer?.id || '')
        let is_label_hit = lid.includes('stadester-labels')
        let is_city_hit = lid.includes('stadester-cities') || is_label_hit || Boolean(hit?.object && (hit.object.coords || hit.object.rawCoords))
        if (!is_city_hit)
          continue
        let city_obj = hit.object || resolvePickedCity(hit.index, opts.stadester_points || [], opts.stadester_pick_table)
        if (!city_obj)
          continue
        let h_coord: [number, number] | null = Array.isArray(hit.coordinate) && Number.isFinite(hit.coordinate[0]) && Number.isFinite(hit.coordinate[1])
          ? [hit.coordinate[0], hit.coordinate[1]]
          : null
        let edge_dist = 0
        if (arg1_from_region_box && !is_label_hit) {
          let computed_dist = resolveCityScreenDistPx(vp, city_obj, opts.screen_x, opts.screen_y, opts.projection)
          if (computed_dist !== null) {
            if (computed_dist > disambiguation_radius + 2)
              continue
            edge_dist = computed_dist
          } else {
            edge_dist = Math.min(disambiguation_radius, 8)
          }
        } else if (!is_label_hit) {
          let computed_dist = resolveCityScreenDistPx(vp, city_obj, opts.screen_x, opts.screen_y, opts.projection)
          if (computed_dist !== null)
            edge_dist = computed_dist
        }
        registerCityCandidate(city_obj, h_coord, edge_dist)
      }
    }

    collectCitiesFromHits(picked_hits, false)
    if (is_touch_tap && region_hits.length > 0)
      collectCitiesFromHits(region_hits, true)

    if (is_touch_tap && vp && has_screen) {
      let nearby_cities = collectNearbyStadesterCities({
        binary_attributes: opts.stadester_binary_attributes,
        disambiguation_radius,
        pick_table: opts.stadester_pick_table,
        points: opts.stadester_points,
        projection: opts.projection,
        screen_x: opts.screen_x!,
        screen_y: opts.screen_y!,
        vp,
      })
      for (let i = 0; i < nearby_cities.length; i++)
        registerCityCandidate(nearby_cities[i].city, nearby_cities[i].coord, nearby_cities[i].edge_dist)
    }

    if (is_touch_tap && city_records.length > 16) {
      city_records.sort((arg0_a, arg1_b) => {
        let a_direct = arg0_a.edge_dist <= 4 ? 0 : 1
        let b_direct = arg1_b.edge_dist <= 4 ? 0 : 1
        if (a_direct !== b_direct)
          return a_direct - b_direct
        if (Math.abs(arg0_a.edge_dist - arg1_b.edge_dist) > 4)
          return arg0_a.edge_dist - arg1_b.edge_dist
        return arg1_b.candidate.population - arg0_a.candidate.population
      })
      city_records = city_records.slice(0, 16)
    }

    for (let i = 0; i < city_records.length; i++) {
      let rec = city_records[i]
      if (seen_keys.has(rec.candidate.id))
        continue
      seen_keys.add(rec.candidate.id)
      recordDist(rec.candidate.id, rec.edge_dist)
      candidates.push(rec.candidate)
    }
  }

  all_gpu_hits = region_hits.length > 0 ? picked_hits.concat(region_hits) : picked_hits
  geo_samples = buildTouchGeoSamples(vp, opts.screen_x, opts.screen_y, border_radius, opts.projection, geo_coord)
  samples_bbox = computeGeoSamplesBBox(geo_samples)

  let pushRsnaCandidate = function (arg0_feat: any, arg1_coord: [number, number] | null, arg2_dist_px: number) {
    let feat = arg0_feat?.raw_feature || arg0_feat
    if (!feat)
      return
    let tid = String(feat.id || feat.properties?.id || '').trim()
    if (!tid)
      return
    let dedup_id = `rsna:${tid}`
    if (seen_keys.has(dedup_id)) {
      recordDist(dedup_id, arg2_dist_px)
      return
    }
    if (!canPushWithOffcenterCap(4, arg2_dist_px))
      return
    seen_keys.add(dedup_id)
    recordDist(dedup_id, arg2_dist_px)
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

  let pushBorderCandidate = function (arg0_feat: any, arg1_coord: [number, number] | null, arg2_dist_px: number) {
    let feat = (arg0_feat?.raw_feature || arg0_feat) as HistoricalBorderFeature
    if (!feat)
      return
    let f_key = getCountryFeaturePanelKey(feat)
    let meta = resolveBorderCandidateMeta(feat, opts.is_historical_borders_active, opts.is_subadmin_borders_active, t)
    let adm_tag = feat.properties?.adm_level !== undefined ? `:adm${feat.properties.adm_level}` : ''
    let dedup_id = `country:${meta.typeTag}:${adm_tag}:${f_key}`
    if (seen_keys.has(dedup_id)) {
      recordDist(dedup_id, arg2_dist_px)
      return
    }
    if (!canPushWithOffcenterCap(meta.sortOrder, arg2_dist_px))
      return
    seen_keys.add(dedup_id)
    recordDist(dedup_id, arg2_dist_px)
    let display_name = String(getFeatureEntityName(feat, meta.categoryLabel)).trim()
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

  //2. Collect rSNA masks (GPU hits + exact geometric containment across tap samples)
  if (opts.is_rsna_active) {
    for (let i = 0; i < all_gpu_hits.length; i++) {
      let hit = all_gpu_hits[i]
      let lid = String(hit?.layer?.id || '')
      if (lid.startsWith('rsna-') || hit?.object?.properties?.is_rsna) {
        let h_coord: [number, number] | null = Array.isArray(hit.coordinate) && Number.isFinite(hit.coordinate[0]) && Number.isFinite(hit.coordinate[1])
          ? [hit.coordinate[0], hit.coordinate[1]]
          : geo_coord
        pushRsnaCandidate(hit.object, h_coord, i < picked_hits.length ? 0 : 1)
      }
    }
    for (let i = 0; i < opts.rsna_features.length; i++) {
      let matched = findFirstMatchingGeoSample(opts.rsna_features[i], geo_samples, samples_bbox)
      if (matched)
        pushRsnaCandidate(opts.rsna_features[i], matched.coord, matched.dist_px)
    }
  }

  //3. Collect custom vector features & user-drawn measurement polygon
  if (opts.custom_vector_visible && opts.custom_vector_features.length > 0) {
    for (let i = 0; i < all_gpu_hits.length; i++) {
      let hit = all_gpu_hits[i]
      if (String(hit?.layer?.id || '').includes('custom-vector') && hit.object)
        pushBorderCandidate(hit.object, geo_coord, i < picked_hits.length ? 0 : 1)
    }
    for (let i = 0; i < opts.custom_vector_features.length; i++) {
      let matched = findFirstMatchingGeoSample(opts.custom_vector_features[i], geo_samples, samples_bbox)
      if (matched)
        pushBorderCandidate(opts.custom_vector_features[i], matched.coord, matched.dist_px)
    }
  }

  if (opts.drawn_polygon_feature) {
    let drawn_hit = all_gpu_hits.some((arg0_h) => String(arg0_h?.layer?.id || '').includes('drawn-polygon'))
    if (drawn_hit) {
      pushBorderCandidate(opts.drawn_polygon_feature, geo_coord, 0)
    } else {
      let matched = findFirstMatchingGeoSample(opts.drawn_polygon_feature, geo_samples, samples_bbox)
      if (matched)
        pushBorderCandidate(opts.drawn_polygon_feature, matched.coord, matched.dist_px)
    }
  }

  //4a. Collect primary historical borders and subadmin tiers (excluding default ISO3 masks)
  should_collect_borders = !opts.is_rsna_active || opts.is_historical_borders_active || Boolean(opts.countries_mode)
  if (should_collect_borders) {
    for (let i = 0; i < all_gpu_hits.length; i++) {
      let hit = all_gpu_hits[i]
      let lid = String(hit?.layer?.id || '')
      if (hit?.object && isIso3MaskFeature(hit.object))
        continue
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
        let hit_dist = i < picked_hits.length ? 0 : 1
        let bin_feat = (lid.includes('historical-borders') && opts.historical_borders_binary)
          ? resolvePickedBinaryBorderFeature({ ...hit, layer: hit.layer }, opts.historical_borders_binary)
          : null
        if (bin_feat)
          pushBorderCandidate(bin_feat, h_coord, hit_dist)
        else if (hit.object && hit.object.feature_idx === undefined)
          pushBorderCandidate(hit.object, h_coord, hit_dist)
      }
    }

    if (geo_samples.length > 0) {
      if (opts.is_historical_borders_active && opts.historical_borders_binary && opts.historical_borders_binary.feature_count > 0) {
        let slice = opts.historical_borders_binary
        let is_unified = opts.historical_borders_dataset === 'adm_unified_borders' || opts.historical_borders_dataset === 'subadmin_borders'
        let tiers = opts.unified_tiers
        let visible_mask = (is_unified && tiers)
          ? {
            adm0: tiers.adm0Visible,
            adm1: tiers.adm1Visible,
            adm2: tiers.adm2Visible,
            adm3: tiers.adm3Visible,
          }
          : undefined
        for (let x = 0; x < geo_samples.length; x++) {
          let sample = geo_samples[x]
          let pick_res = pickBinarySliceAtLngLat(slice, sample.coord[0], sample.coord[1], visible_mask)
          for (let k = 0; k < pick_res.hits.length; k++) {
            let feat = materializeBinaryFeature(slice, pick_res.hits[k])
            if (feat)
              pushBorderCandidate(feat, sample.coord, sample.dist_px)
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
          let matched = findFirstMatchingGeoSample(feat, geo_samples, samples_bbox)
          if (matched)
            pushBorderCandidate(feat, matched.coord, matched.dist_px)
        }
      } else if (opts.is_historical_borders_active && !opts.is_subadmin_borders_active) {
        let hist_feats = (opts.historical_borders_features && opts.historical_borders_features.length > 0)
          ? opts.historical_borders_features
          : opts.effective_country_features
        for (let i = 0; i < hist_feats.length; i++) {
          let feat = hist_feats[i]
          if (isIso3MaskFeature(feat))
            continue
          let matched = findFirstMatchingGeoSample(feat, geo_samples, samples_bbox)
          if (matched)
            pushBorderCandidate(feat, matched.coord, matched.dist_px)
        }
      }
    }
  }

  //4b. Default ISO3 masks are selectable only via multi-entity disambiguation (denoted as Mask),
  //or in Country Statistics mode when neither Historical Borders nor Subadmin is active
  non_mask_count = candidates.length
  allow_direct_iso3_mask = Boolean(opts.countries_mode && !opts.is_historical_borders_active && !opts.is_subadmin_borders_active)
  should_attach_iso3_mask = Boolean(non_mask_count >= 2 || (opts.countries_mode && non_mask_count >= 1))
  if ((allow_direct_iso3_mask || should_attach_iso3_mask) && has_geo && opts.country_features.length > 0) {
    for (let i = 0; i < opts.country_features.length; i++) {
      if (featureContainsLngLat(click_lng!, click_lat!, opts.country_features[i]))
        pushBorderCandidate(opts.country_features[i], geo_coord, 0)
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

  //6. Sort candidates from major to lesser: Polity -> ADM1..ADM3 -> rSNA -> Mask -> Custom -> Drawn -> Settlement
  candidates.sort((arg0_a, arg1_b) => {
    if (arg0_a.sortOrder !== arg1_b.sortOrder)
      return arg0_a.sortOrder - arg1_b.sortOrder
    if (is_touch_tap) {
      let dist_a = candidate_dist_map.get(arg0_a.id) ?? 999
      let dist_b = candidate_dist_map.get(arg1_b.id) ?? 999
      if (arg0_a.kind === 'city' && arg1_b.kind === 'city') {
        let a_direct = dist_a <= 4 ? 0 : 1
        let b_direct = dist_b <= 4 ? 0 : 1
        if (a_direct !== b_direct)
          return a_direct - b_direct
        if (Math.abs(dist_a - dist_b) > 6)
          return dist_a - dist_b
        return arg1_b.population - arg0_a.population
      }
      let a_center = dist_a === 0 ? 0 : 1
      let b_center = dist_b === 0 ? 0 : 1
      if (a_center !== b_center)
        return a_center - b_center
      if (Math.abs(dist_a - dist_b) > 4)
        return dist_a - dist_b
    } else if (arg0_a.kind === 'city' && arg1_b.kind === 'city') {
      return arg1_b.population - arg0_a.population
    }
    let name_cmp = arg0_a.displayName.localeCompare(arg1_b.displayName)
    if (name_cmp !== 0)
      return name_cmp
    return arg0_a.categoryLabel.localeCompare(arg1_b.categoryLabel)
  })

  //Return statement
  return candidates
}


export interface CountMapHoverClickableTierOptions {
  binary_pick_hits?: number[] | null
  countries_mode?: boolean
  country_features: CountryFeature[]
  custom_vector_features: CountryFeature[]
  custom_vector_visible: boolean
  deck_ref: React.RefObject<any>
  disambiguation_radius?: number
  drawn_polygon_feature?: CountryFeature | null
  effective_country_features: CountryFeature[]
  has_valid_geo: boolean
  historical_borders_binary?: SubadminBinarySlice
  historical_borders_dataset?: string
  historical_borders_features?: any[]
  hover_lat: number | null
  hover_lng: number | null
  is_historical_borders_active: boolean
  is_playing?: boolean
  is_rsna_active: boolean
  is_subadmin_borders_active: boolean
  pick_info?: any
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
 * Classifies how many distinct clickable entities lie under a desktop hover position using the same
 * rules and deduplication keys as `collectMapClickCandidates`, short-circuiting at 2:
 * - `0`: nothing clickable (`grab` cursor for panning)
 * - `1`: single entity selected directly on click (`pointer` cursor)
 * - `2`: multiple entities opening the disambiguation dropdown (`crosshair` cursor)
 *
 * @param {CountMapHoverClickableTierOptions} arg0_options
 *
 * @returns {0 | 1 | 2}
 */
export function countMapHoverClickableTier (
  arg0_options: CountMapHoverClickableTierOptions
): 0 | 1 | 2 {
  //Convert from parameters
  let opts = arg0_options
  let has_geo = Boolean(
    opts.has_valid_geo &&
    opts.hover_lng !== null &&
    opts.hover_lat !== null &&
    Number.isFinite(opts.hover_lng) &&
    Number.isFinite(opts.hover_lat)
  )
  let hover_lat = opts.hover_lat
  let hover_lng = opts.hover_lng
  let t = opts.t

  //Declare local instance variables
  let allow_direct_iso3_mask: boolean
  let deck_inst: any
  let disambiguation_radius = Math.max(opts.disambiguation_radius ?? 0, opts.pick_radius, 3)
  let has_non_city_entity = false
  let has_screen = Boolean(
    opts.screen_x !== undefined &&
    opts.screen_y !== undefined &&
    Number.isFinite(opts.screen_x) &&
    Number.isFinite(opts.screen_y)
  )
  let pick_info = opts.pick_info
  let seen_keys = new Set<string>()
  let should_collect_borders = !opts.is_rsna_active || opts.is_historical_borders_active || Boolean(opts.countries_mode)

  //Function body
  let registerBorderFeat = function (arg0_feat: any, arg1_allow_iso3_mask: boolean = false): boolean {
    let feat = arg0_feat?.raw_feature || arg0_feat
    if (!feat)
      return false
    if (!arg1_allow_iso3_mask && isIso3MaskFeature(feat))
      return false
    let f_key = getCountryFeaturePanelKey(feat)
    let meta = resolveBorderCandidateMeta(feat, opts.is_historical_borders_active, opts.is_subadmin_borders_active, t)
    let adm_tag = feat.properties?.adm_level !== undefined ? `:adm${feat.properties.adm_level}` : ''
    seen_keys.add(`country:${meta.typeTag}:${adm_tag}:${f_key}`)
    has_non_city_entity = true
    return seen_keys.size >= 2
  }

  let registerRsnaFeat = function (arg0_feat: any): boolean {
    let feat = arg0_feat?.raw_feature || arg0_feat
    if (!feat)
      return false
    let tid = String(feat.id || feat.properties?.id || '').trim()
    if (!tid)
      return false
    seen_keys.add(`rsna:${tid}`)
    has_non_city_entity = true
    return seen_keys.size >= 2
  }

  let registerCityHit = function (arg0_hit: any): boolean {
    let lid = String(arg0_hit?.layer?.id || '')
    let is_city_hit = (
      lid.includes('stadester-cities') ||
      lid.includes('stadester-labels') ||
      Boolean(arg0_hit?.object && (arg0_hit.object.coords || arg0_hit.object.rawCoords))
    )
    if (!is_city_hit)
      return false
    let city_obj = arg0_hit.object || resolvePickedCity(arg0_hit.index, opts.stadester_points || [], opts.stadester_pick_table)
    if (!city_obj)
      return false
    let c_key = String(city_obj.key || city_obj.id || '')
    if (!c_key)
      return false
    seen_keys.add(`city:${c_key}`)
    return seen_keys.size >= 2
  }

  //1. Fast CPU checks first: binary DVSB borders, GeoJSON borders, rSNA, custom vectors, drawn polygon
  if (should_collect_borders) {
    if (opts.is_historical_borders_active && opts.historical_borders_binary && opts.historical_borders_binary.feature_count > 0 && has_geo) {
      let slice = opts.historical_borders_binary
      let bin_hits = opts.binary_pick_hits
      if (!bin_hits) {
        let is_unified = opts.historical_borders_dataset === 'adm_unified_borders' || opts.historical_borders_dataset === 'subadmin_borders'
        let tiers = opts.unified_tiers
        let visible_mask = (is_unified && tiers)
          ? {
            adm0: tiers.adm0Visible,
            adm1: tiers.adm1Visible,
            adm2: tiers.adm2Visible,
            adm3: tiers.adm3Visible,
          }
          : undefined
        bin_hits = pickBinarySliceAtLngLat(slice, hover_lng!, hover_lat!, visible_mask).hits
      }
      for (let i = 0; i < bin_hits.length; i++) {
        let feat = materializeBinaryFeature(slice, bin_hits[i])
        if (feat && registerBorderFeat(feat))
          return 2
      }
    } else if (has_geo && opts.is_subadmin_borders_active && opts.historical_borders_features && opts.historical_borders_features.length > 0) {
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
        if (featureContainsLngLat(hover_lng!, hover_lat!, feat) && registerBorderFeat(feat))
          return 2
      }
    } else if (has_geo && opts.is_historical_borders_active && !opts.is_subadmin_borders_active) {
      let hist_feats = (opts.historical_borders_features && opts.historical_borders_features.length > 0)
        ? opts.historical_borders_features
        : opts.effective_country_features
      for (let i = 0; i < hist_feats.length; i++) {
        let feat = hist_feats[i]
        if (isIso3MaskFeature(feat))
          continue
        if (featureContainsLngLat(hover_lng!, hover_lat!, feat) && registerBorderFeat(feat))
          return 2
      }
    }

    if (pick_info && !(opts.is_historical_borders_active && opts.historical_borders_binary)) {
      let p_lid = String(pick_info?.layer?.id || '')
      if (
        p_lid.includes('historical-borders') ||
        (pick_info.object && (
          pick_info.object.properties?.gwcode !== undefined ||
          pick_info.object.properties?.keyframes !== undefined ||
          pick_info.object.properties?.adm_level !== undefined
        ))
      ) {
        if (pick_info.object && pick_info.object.feature_idx === undefined && registerBorderFeat(pick_info.object))
          return 2
      }
    }
  }

  if (opts.is_rsna_active) {
    if (pick_info) {
      let p_lid = String(pick_info?.layer?.id || '')
      if ((p_lid.startsWith('rsna-') || pick_info?.object?.properties?.is_rsna) && registerRsnaFeat(pick_info.object))
        return 2
    }
    if (has_geo) {
      for (let i = 0; i < opts.rsna_features.length; i++) {
        if (featureContainsLngLat(hover_lng!, hover_lat!, opts.rsna_features[i]) && registerRsnaFeat(opts.rsna_features[i]))
          return 2
      }
    }
  }

  if (opts.custom_vector_visible && opts.custom_vector_features.length > 0) {
    if (pick_info && String(pick_info?.layer?.id || '').includes('custom-vector') && pick_info.object) {
      if (registerBorderFeat(pick_info.object))
        return 2
    }
    if (has_geo) {
      for (let i = 0; i < opts.custom_vector_features.length; i++) {
        if (featureContainsLngLat(hover_lng!, hover_lat!, opts.custom_vector_features[i]) && registerBorderFeat(opts.custom_vector_features[i]))
          return 2
      }
    }
  }

  if (opts.drawn_polygon_feature) {
    let drawn_hit = Boolean(pick_info && String(pick_info?.layer?.id || '').includes('drawn-polygon'))
    if ((drawn_hit || (has_geo && featureContainsLngLat(hover_lng!, hover_lat!, opts.drawn_polygon_feature))) && registerBorderFeat(opts.drawn_polygon_feature))
      return 2
  }

  //Early ISO3 mask attachment short-circuit before GPU city picking when Country Statistics mode is on
  let has_iso3_mask_at_point: boolean | null = null
  let checkIso3MaskContains = function (): boolean {
    if (has_iso3_mask_at_point !== null)
      return has_iso3_mask_at_point
    if (!has_geo || opts.country_features.length === 0) {
      has_iso3_mask_at_point = false
      return false
    }
    for (let i = 0; i < opts.country_features.length; i++) {
      if (featureContainsLngLat(hover_lng!, hover_lat!, opts.country_features[i])) {
        has_iso3_mask_at_point = true
        return true
      }
    }
    has_iso3_mask_at_point = false
    return false
  }

  if (seen_keys.size === 1 && opts.countries_mode && checkIso3MaskContains())
    return 2

  //2. Stadestér cities & labels via layer-filtered GPU pick (matches desktop disambiguation radius)
  if (opts.stadester_enabled && !opts.is_playing) {
    if (pick_info && registerCityHit(pick_info))
      return 2

    deck_inst = opts.deck_ref.current?.deck || opts.deck_ref.current
    if (deck_inst && has_screen && typeof deck_inst.pickMultipleObjects === 'function') {
      let stadester_layer_ids: string[] = []
      let all_layers = deck_inst.layerManager?.getLayers ? deck_inst.layerManager.getLayers() : []
      for (let i = 0; i < all_layers.length; i++) {
        let lyr = all_layers[i]
        if (lyr?.parent)
          continue
        let lid = String(lyr?.id || '')
        if (lyr?.props?.pickable && (lid.includes('stadester-cities') || lid.includes('stadester-labels')))
          stadester_layer_ids.push(lid)
      }

      if (stadester_layer_ids.length > 0) {
        try {
          let city_hits = deck_inst.pickMultipleObjects({
            depth: has_non_city_entity ? 1 : 4,
            layerIds: stadester_layer_ids,
            radius: disambiguation_radius,
            x: opts.screen_x,
            y: opts.screen_y,
          })
          if (Array.isArray(city_hits)) {
            for (let i = 0; i < city_hits.length; i++) {
              if (registerCityHit(city_hits[i]))
                return 2
            }
          }
        } catch {
          //Ignore Deck.gl picking errors under WebGL context transitions
        }
      }
    }
  }

  //3. Final ISO3 country mask evaluation matching collectMapClickCandidates + handle_click rules
  if (seen_keys.size >= 2)
    return 2

  if (seen_keys.size === 1) {
    if (opts.countries_mode && checkIso3MaskContains())
      return 2

    //Return statement
    return 1
  }

  allow_direct_iso3_mask = Boolean(opts.countries_mode && !opts.is_historical_borders_active && !opts.is_subadmin_borders_active)
  if (allow_direct_iso3_mask && has_geo && opts.country_features.length > 0) {
    for (let i = 0; i < opts.country_features.length; i++) {
      if (featureContainsLngLat(hover_lng!, hover_lat!, opts.country_features[i]) && registerBorderFeat(opts.country_features[i], true))
        return 2
    }
    if (seen_keys.size === 1)
      return 1
  }

  //Return statement
  return 0
}
