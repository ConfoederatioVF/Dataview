import { useCallback, useRef } from 'react'
import { MAP_CONFIG } from '@common'
import { invertEqualEarth } from '@framework/geopng/equal_earth.ts'
import {
  CountryFeature,
  findCountryAtLngLat,
  isPointInGeometry,
} from '@framework/geopng/polygon_binning.ts'
import { sampleRasterAt } from '@framework/geopng/sample_raster'
import type {
  DecodedRaster,
  InspectionData,
  ProjectionType,
} from '@framework/geopng/types.ts'
import { getTouchCssPixelScale, isMobileDesktopMode } from '@framework/utils/mobile_viewport.ts'
import type { WorkerBinaryAttributes, WorkerPickTable } from '@framework/stadester/stadester.worker.ts'
import type { HistoricalBorderFeature } from '@server/AtlasBordersService'
import { materializeBinaryFeature, resolvePickedBinaryBorderFeature, type SubadminBinarySlice } from '@framework/atlas/dvsb_format.ts'
import { pickBinarySliceAtLngLat } from '@framework/atlas/binary_slice_spatial_index.ts'
import {
  collectMapClickCandidates,
  countMapHoverClickableTier,
  type MapDisambiguationCandidate,
  type MapDisambiguationState,
} from './map_click_disambiguation.ts'
import { featureContainsLngLat, isIso3MaskFeature } from './map_click_disambiguation_helpers.ts'

let EMPTY_COUNTRY_ARRAY: CountryFeature[] = []

export interface UseMapViewerSamplingOptions {
  clip_max?: boolean
  countries_mode?: boolean
  country_features: CountryFeature[]
  custom_vector_features: CountryFeature[]
  custom_vector_visible: boolean
  deck_ref: React.RefObject<any>
  drawn_polygon_feature?: CountryFeature | null
  effective_country_features: CountryFeature[]
  handleMapClick: (click_x: number, click_y: number, info: any) => boolean
  historical_borders_binary?: SubadminBinarySlice
  historical_borders_dataset?: string
  historical_borders_features?: any[]
  is_country_isolated?: boolean
  is_drawing: boolean
  is_editing_shape: boolean
  is_historical_borders_active: boolean
  is_mobile?: boolean
  is_playing?: boolean
  is_raster_displayed?: boolean
  is_rsna_active?: boolean
  is_subadmin_borders_active?: boolean
  last_pointer_type_ref?: React.MutableRefObject<string | null>
  max_val?: number
  min_val?: number
  on_hover_clickable_tier_change?: (arg0_tier: 0 | 1 | 2) => void
  on_hover_country?: (country: CountryFeature | null) => void
  on_hover_raster_data_change?: (arg0_has_data: boolean) => void
  on_hover_rsna_feature?: (arg0_feat: any | null, arg1_pos?: { x: number; y: number } | null) => void
  on_inspect?: (data: InspectionData | null) => void
  on_resolve_candidate?: (
    arg0_candidate: MapDisambiguationCandidate,
    arg1_coord: [number, number] | null,
    arg2_screen: { x: number; y: number } | null
  ) => void
  on_set_disambiguation?: (arg0_state: MapDisambiguationState | null) => void
  pick_radius?: number
  projection: ProjectionType
  raster: DecodedRaster | null
  rsna_features?: any[]
  selected_countries?: CountryFeature[]
  set_cursor_pos: (arg0_pos: { x: number; y: number } | null) => void
  set_hovered_city: React.Dispatch<React.SetStateAction<any>>
  set_hovered_city_pos: React.Dispatch<React.SetStateAction<{ x: number; y: number } | null>>
  set_hovered_historical_feature: React.Dispatch<React.SetStateAction<HistoricalBorderFeature | null>>
  set_inspect_data: React.Dispatch<React.SetStateAction<InspectionData | null>>
  show_tooltips?: boolean
  stadester_enabled?: boolean
  stadester_pick_ctx_ref?: React.MutableRefObject<{ binary_attributes?: WorkerBinaryAttributes; pick_table?: WorkerPickTable; points?: any[] }>
  stadester_pick_table?: WorkerPickTable
  stadester_points?: any[]
  suppress_post_draw_click_until_ref?: React.MutableRefObject<number>
  t?: any
  unified_tiers?: {
    adm0Visible?: boolean
    adm1Visible?: boolean
    adm2Visible?: boolean
    adm3Visible?: boolean
  }
}

/**
 * Hook to manage raster sampling, hover picking, and click selection for countries and borders.
 *
 * @param {UseMapViewerSamplingOptions} arg0_options
 *
 * @returns {object}
 */
export function useMapViewerSampling (arg0_options: UseMapViewerSamplingOptions) {
  //Convert from parameters
  let clip_max = Boolean(arg0_options.clip_max)
  let countries_mode = arg0_options.countries_mode
  let country_features = arg0_options.country_features
  let custom_vector_features = arg0_options.custom_vector_features
  let custom_vector_visible = arg0_options.custom_vector_visible
  let deck_ref = arg0_options.deck_ref
  let drawn_polygon_feature = arg0_options.drawn_polygon_feature
  let effective_country_features = arg0_options.effective_country_features
  let handleMapClick = arg0_options.handleMapClick
  let historical_borders_binary = arg0_options.historical_borders_binary
  let historical_borders_dataset = arg0_options.historical_borders_dataset
  let historical_borders_features = arg0_options.historical_borders_features
  let is_country_isolated = Boolean(arg0_options.is_country_isolated)
  let is_drawing = arg0_options.is_drawing
  let is_historical_borders_active = arg0_options.is_historical_borders_active
  let is_mobile = Boolean(arg0_options.is_mobile)
  let is_playing = Boolean(arg0_options.is_playing)
  let is_raster_displayed = Boolean(arg0_options.is_raster_displayed)
  let is_rsna_active = Boolean(arg0_options.is_rsna_active)
  let is_subadmin_borders_active = Boolean(arg0_options.is_subadmin_borders_active)
  let last_pointer_type_ref = arg0_options.last_pointer_type_ref
  let max_val = arg0_options.max_val
  let min_val = arg0_options.min_val
  let on_hover_clickable_tier_change = arg0_options.on_hover_clickable_tier_change
  let on_hover_country = arg0_options.on_hover_country
  let on_hover_raster_data_change = arg0_options.on_hover_raster_data_change
  let on_hover_rsna_feature = arg0_options.on_hover_rsna_feature
  let on_inspect = arg0_options.on_inspect
  let on_resolve_candidate = arg0_options.on_resolve_candidate
  let on_set_disambiguation = arg0_options.on_set_disambiguation
  let pick_radius = arg0_options.pick_radius ?? 2
  let projection = arg0_options.projection
  let raster = arg0_options.raster
  let rsna_features = arg0_options.rsna_features || []
  let selected_countries = arg0_options.selected_countries || EMPTY_COUNTRY_ARRAY
  let set_cursor_pos = arg0_options.set_cursor_pos
  let set_hovered_city = arg0_options.set_hovered_city
  let set_hovered_city_pos = arg0_options.set_hovered_city_pos
  let set_hovered_historical_feature = arg0_options.set_hovered_historical_feature
  let set_inspect_data = arg0_options.set_inspect_data
  let show_tooltips = arg0_options.show_tooltips !== false
  let stadester_enabled = Boolean(arg0_options.stadester_enabled)
  let stadester_pick_ctx_ref = arg0_options.stadester_pick_ctx_ref
  let stadester_pick_table = arg0_options.stadester_pick_table
  let stadester_points = arg0_options.stadester_points
  let suppress_post_draw_click_until_ref = arg0_options.suppress_post_draw_click_until_ref
  let t = arg0_options.t
  let unified_tiers = arg0_options.unified_tiers

  //Declare local instance variables
  let hover_raf_ref = useRef<number | null>(null)
  let is_interacting_ref = useRef<boolean>(false)
  let last_country_ref = useRef<CountryFeature | null>(null)
  let last_hovered_binary_idx_ref = useRef<number>(-1)
  let last_hovered_binary_slice_ref = useRef<SubadminBinarySlice | undefined>(undefined)
  let last_hovered_country_code_ref = useRef<string | null | undefined>(null)
  let pending_pointer_pos_ref = useRef<{ x: number; y: number } | null>(null)
  let pending_touch_pos_ref = useRef<{ x: number; y: number } | null>(null)
  let touch_pick_raf_ref = useRef<number | null>(null)

  //Function body
  let sample_raster_at = useCallback(
    (coordX: number, coordY: number): InspectionData | null => {
      return sampleRasterAt(
        coordX,
        coordY,
        raster,
        projection,
        effective_country_features,
        Boolean((countries_mode || is_historical_borders_active) && !is_subadmin_borders_active && !historical_borders_binary),
        last_country_ref.current,
        {
          clipMax: clip_max,
          maxVal: max_val,
          minVal: min_val,
        }
      )
    },
    [raster, effective_country_features, projection, countries_mode, historical_borders_binary, is_historical_borders_active, is_subadmin_borders_active, clip_max, max_val, min_val]
  )

  let sample_pointer_at = useCallback(
    (arg0_x: number, arg1_y: number) => {
      let x = arg0_x
      let y = arg1_y

      if (!deck_ref.current)
        return

      let deck_inst = deck_ref.current?.deck || deck_ref.current
      let viewports = deck_inst?.getViewports ? deck_inst.getViewports() : []
      let vp = viewports[0]
      let insp: InspectionData | null = null
      let unprojected_coord: [number, number] | null = null

      if (vp && typeof vp.unproject === 'function') {
        try {
          let pt = vp.unproject([x, y], { targetZ: 0 })
          if (pt && Number.isFinite(pt[0]) && Number.isFinite(pt[1]))
            unprojected_coord = [pt[0], pt[1]]
        } catch {
          // Ignore unproject calculation errors
        }
      }

      if (is_drawing) {
        set_inspect_data(null)
        set_hovered_city(null)
        set_hovered_city_pos(null)
        set_hovered_historical_feature(null)
        last_hovered_country_code_ref.current = null
        if (on_hover_country)
          on_hover_country(null)
        if (on_hover_clickable_tier_change)
          on_hover_clickable_tier_change(0)
        if (on_hover_raster_data_change)
          on_hover_raster_data_change(false)
        return
      }

      let hover_lng: number | null = null
      let hover_lat: number | null = null
      if (unprojected_coord) {
        if (projection === 'EqualEarth') {
          let inv = invertEqualEarth(unprojected_coord[0], unprojected_coord[1])
          hover_lng = inv[0]
          hover_lat = inv[1]
        } else {
          hover_lng = unprojected_coord[0]
          hover_lat = unprojected_coord[1]
        }
        if (show_tooltips) {
          insp = sample_raster_at(unprojected_coord[0], unprojected_coord[1])
          set_inspect_data(insp)
        } else if (is_raster_displayed) {
          insp = sampleRasterAt(
            unprojected_coord[0],
            unprojected_coord[1],
            raster,
            projection,
            EMPTY_COUNTRY_ARRAY,
            false,
            null,
            { clipMax: clip_max, maxVal: max_val, minVal: min_val }
          )
        }
      } else if (show_tooltips) {
        set_inspect_data(null)
      }

      let has_valid_hover_geo = hover_lng !== null && hover_lat !== null &&
        Number.isFinite(hover_lng) && Number.isFinite(hover_lat) &&
        hover_lng >= -180 && hover_lng <= 180 &&
        hover_lat >= -90 && hover_lat <= 90

      //CPU O(1) spatial-grid hover picking for all binary border layers (ADM0 de facto/de jure & Subadmin/Unified)
      let binary_pick_hits: number[] | null = null
      let handled_binary_borders = false
      let binary_hovered_feature: HistoricalBorderFeature | null = null
      if (is_historical_borders_active && historical_borders_binary && has_valid_hover_geo) {
        handled_binary_borders = true
        let is_unified = historical_borders_dataset === 'adm_unified_borders' || historical_borders_dataset === 'subadmin_borders'
        let visible_mask = (is_unified && unified_tiers)
          ? {
            adm0: unified_tiers.adm0Visible,
            adm1: unified_tiers.adm1Visible,
            adm2: unified_tiers.adm2Visible,
            adm3: unified_tiers.adm3Visible,
          }
          : undefined
        let pick_res = pickBinarySliceAtLngLat(historical_borders_binary, hover_lng!, hover_lat!, visible_mask)
        binary_pick_hits = pick_res.hits
        if (pick_res.primary >= 0)
          binary_hovered_feature = materializeBinaryFeature(historical_borders_binary, pick_res.primary)
        if (
          pick_res.primary !== last_hovered_binary_idx_ref.current ||
          historical_borders_binary !== last_hovered_binary_slice_ref.current
        ) {
          last_hovered_binary_idx_ref.current = pick_res.primary
          last_hovered_binary_slice_ref.current = historical_borders_binary
          set_hovered_historical_feature(binary_hovered_feature)
        }
      } else {
        last_hovered_binary_idx_ref.current = -1
        last_hovered_binary_slice_ref.current = undefined
      }

      //Only invoke Deck.gl GPU pickObject when non-binary pickable overlays (cities, rSNA, custom vectors, drawn) are active
      let needs_gpu_pick = !handled_binary_borders ||
        stadester_enabled ||
        is_rsna_active ||
        (custom_vector_visible && custom_vector_features.length > 0) ||
        Boolean(drawn_polygon_feature)
      let pick_info = needs_gpu_pick ? deck_ref.current.pickObject({ x, y }) : null

      if (!handled_binary_borders) {
        if (pick_info) {
          if (pick_info.coordinate && !unprojected_coord) {
            if (projection === 'EqualEarth') {
              let inv = invertEqualEarth(pick_info.coordinate[0], pick_info.coordinate[1])
              hover_lng = inv[0]
              hover_lat = inv[1]
            } else {
              hover_lng = pick_info.coordinate[0]
              hover_lat = pick_info.coordinate[1]
            }
            if (show_tooltips) {
              insp = sample_raster_at(pick_info.coordinate[0], pick_info.coordinate[1])
              set_inspect_data(insp)
            } else if (is_raster_displayed) {
              insp = sampleRasterAt(
                pick_info.coordinate[0],
                pick_info.coordinate[1],
                raster,
                projection,
                EMPTY_COUNTRY_ARRAY,
                false,
                null,
                { clipMax: clip_max, maxVal: max_val, minVal: min_val }
              )
            }
          }
          let has_valid_hover_pick_geo = hover_lng !== null && hover_lat !== null &&
            Number.isFinite(hover_lng) && Number.isFinite(hover_lat) &&
            hover_lng >= -180 && hover_lng <= 180 &&
            hover_lat >= -90 && hover_lat <= 90
          if (
            pick_info.layer?.id?.includes('historical-borders') ||
            pick_info.layer?.id?.includes('custom-vector') ||
            pick_info.layer?.id?.includes('drawn-polygon') ||
            (pick_info.object && (
              pick_info.object.properties?.gwcode !== undefined ||
              pick_info.object.properties?.keyframes !== undefined ||
              pick_info.object.properties?.is_custom !== undefined ||
              pick_info.object.properties?.is_drawn !== undefined
            ))
          ) {
            let resolved_hov = (pick_info.layer?.id?.includes('historical-borders') && historical_borders_binary)
              ? (resolvePickedBinaryBorderFeature(pick_info, historical_borders_binary) || pick_info.object || null)
              : (pick_info.object?.raw_feature || pick_info.object || null)
            set_hovered_historical_feature(resolved_hov)
          } else if (has_valid_hover_pick_geo && custom_vector_visible && custom_vector_features.length > 0) {
            let hover_custom = findCountryAtLngLat(hover_lng!, hover_lat!, custom_vector_features)
            set_hovered_historical_feature(hover_custom as unknown as HistoricalBorderFeature || null)
          } else if (has_valid_hover_pick_geo && drawn_polygon_feature && isPointInGeometry(hover_lng!, hover_lat!, drawn_polygon_feature.geometry)) {
            set_hovered_historical_feature(drawn_polygon_feature as unknown as HistoricalBorderFeature)
          } else {
            set_hovered_historical_feature((arg0_prev) => (arg0_prev ? null : null))
          }
        } else {
          if (has_valid_hover_geo && custom_vector_visible && custom_vector_features.length > 0) {
            let hover_custom = findCountryAtLngLat(hover_lng!, hover_lat!, custom_vector_features)
            set_hovered_historical_feature(hover_custom as unknown as HistoricalBorderFeature || null)
          } else if (has_valid_hover_geo && drawn_polygon_feature && isPointInGeometry(hover_lng!, hover_lat!, drawn_polygon_feature.geometry)) {
            set_hovered_historical_feature(drawn_polygon_feature as unknown as HistoricalBorderFeature)
          } else {
            set_hovered_historical_feature((arg0_prev) => (arg0_prev ? null : null))
          }
        }
      } else if (pick_info) {
        if (
          pick_info.layer?.id?.includes('custom-vector') ||
          pick_info.layer?.id?.includes('drawn-polygon')
        ) {
          let resolved_hov = pick_info.object?.raw_feature || pick_info.object || null
          if (resolved_hov)
            set_hovered_historical_feature(resolved_hov)
        }
      }

      if ((countries_mode || is_historical_borders_active) && !is_subadmin_borders_active && on_hover_country) {
        let local_country: CountryFeature | null = null
        if (handled_binary_borders) {
          local_country = binary_hovered_feature as unknown as CountryFeature | null
        } else {
          let has_valid_hover_geo_country = hover_lng !== null && hover_lat !== null &&
            Number.isFinite(hover_lng) && Number.isFinite(hover_lat) &&
            hover_lng >= -180 && hover_lng <= 180 &&
            hover_lat >= -90 && hover_lat <= 90
          local_country = (has_valid_hover_geo_country && effective_country_features.length > 0)
            ? findCountryAtLngLat(hover_lng!, hover_lat!, effective_country_features)
            : null
        }
        let next_code = local_country?.properties?.name || insp?.countryName || null
        if (last_hovered_country_code_ref.current !== next_code) {
          last_hovered_country_code_ref.current = next_code
          on_hover_country(local_country)
        }
      }

      if (on_hover_clickable_tier_change || on_hover_raster_data_change) {
        let final_valid_geo = Boolean(
          hover_lng !== null &&
          hover_lat !== null &&
          Number.isFinite(hover_lng) &&
          Number.isFinite(hover_lat) &&
          hover_lng >= -180 &&
          hover_lng <= 180 &&
          hover_lat >= -90 &&
          hover_lat <= 90
        )

        if (on_hover_raster_data_change) {
          let has_raster_data_cell = Boolean(
            is_raster_displayed &&
            insp &&
            insp.value !== null &&
            Number.isFinite(insp.value)
          )
          if (has_raster_data_cell && is_country_isolated && selected_countries.length > 0 && final_valid_geo) {
            has_raster_data_cell = selected_countries.some((arg0_c) => featureContainsLngLat(hover_lng!, hover_lat!, arg0_c))
          }
          on_hover_raster_data_change(has_raster_data_cell)
        }

        if (on_hover_clickable_tier_change) {
          let desktop_disambig_radius = Math.max(pick_radius, MAP_CONFIG.desktopDisambiguationRadius ?? 4)
          let clickable_tier = countMapHoverClickableTier({
            binary_pick_hits,
            countries_mode,
            country_features,
            custom_vector_features,
            custom_vector_visible,
            deck_ref,
            disambiguation_radius: desktop_disambig_radius,
            drawn_polygon_feature,
            effective_country_features,
            has_valid_geo: final_valid_geo,
            historical_borders_binary,
            historical_borders_dataset,
            historical_borders_features,
            hover_lat,
            hover_lng,
            is_historical_borders_active,
            is_playing,
            is_rsna_active,
            is_subadmin_borders_active,
            pick_info,
            pick_radius,
            rsna_features,
            screen_x: x,
            screen_y: y,
            stadester_enabled,
            stadester_pick_table: stadester_pick_ctx_ref?.current?.pick_table ?? stadester_pick_table,
            stadester_points: stadester_pick_ctx_ref?.current?.points ?? stadester_points,
            t,
            unified_tiers,
          })
          on_hover_clickable_tier_change(clickable_tier)
        }
      }
    },
    [
      clip_max,
      countries_mode,
      country_features,
      custom_vector_features,
      custom_vector_visible,
      deck_ref,
      drawn_polygon_feature,
      effective_country_features,
      historical_borders_binary,
      historical_borders_dataset,
      historical_borders_features,
      is_country_isolated,
      is_drawing,
      is_historical_borders_active,
      is_playing,
      is_raster_displayed,
      is_rsna_active,
      is_subadmin_borders_active,
      max_val,
      min_val,
      on_hover_clickable_tier_change,
      on_hover_country,
      on_hover_raster_data_change,
      pick_radius,
      projection,
      raster,
      rsna_features,
      sample_raster_at,
      selected_countries,
      set_hovered_city,
      set_hovered_city_pos,
      set_hovered_historical_feature,
      set_inspect_data,
      show_tooltips,
      stadester_enabled,
      stadester_pick_ctx_ref,
      stadester_pick_table,
      stadester_points,
      suppress_post_draw_click_until_ref,
      t,
      unified_tiers,
    ]
  )

  let handle_hover = useCallback(
    (arg0_info: any) => {
      let info = arg0_info

      if (is_drawing || is_interacting_ref.current || !info)
        return

      if (info.layer?.id?.includes('rsna-') || info.object?.properties?.is_rsna) {
        let rsna_feat = (info.object && info.object.raw_feature) ? info.object.raw_feature : info.object
        if (on_hover_rsna_feature)
          on_hover_rsna_feature(rsna_feat || null, (info.x !== undefined && info.y !== undefined) ? { x: info.x, y: info.y } : null)
        return
      } else if (on_hover_rsna_feature) {
        on_hover_rsna_feature(null, null)
      }

      if (is_historical_borders_active && historical_borders_binary)
        return

      if (
        info.layer?.id?.includes('historical-borders') ||
        info.layer?.id?.includes('custom-vector') ||
        info.layer?.id?.includes('drawn-polygon') ||
        (info.object && (
          info.object.properties?.gwcode !== undefined ||
          info.object.properties?.keyframes !== undefined ||
          info.object.properties?.is_custom !== undefined ||
          info.object.properties?.is_drawn !== undefined
        ))
      ) {
        let resolved_hov = (info.layer?.id?.includes('historical-borders') && historical_borders_binary)
          ? (resolvePickedBinaryBorderFeature(info, historical_borders_binary) || info.object || null)
          : (info.object?.raw_feature || info.object || null)
        set_hovered_historical_feature(resolved_hov)
      } else {
        set_hovered_historical_feature((arg0_prev) => (arg0_prev ? null : null))
      }
    },
    [historical_borders_binary, is_drawing, is_historical_borders_active, on_hover_rsna_feature, set_hovered_historical_feature]
  )

  let handle_click = useCallback(
    (arg0_info: any, arg1_event?: any) => {
      if (suppress_post_draw_click_until_ref && Date.now() < suppress_post_draw_click_until_ref.current)
        return

      let info = arg0_info
      if (is_drawing) {
        let click_x = info.x
        let click_y = info.y
        if (click_x === undefined || click_y === undefined)
          return

        if (handleMapClick(click_x, click_y, info))
          return
      }

      let x_coord: number | null = null
      let y_coord: number | null = null

      if (info.coordinate && Number.isFinite(info.coordinate[0]) && Number.isFinite(info.coordinate[1])) {
        x_coord = info.coordinate[0]
        y_coord = info.coordinate[1]
      } else if (info.x !== undefined && info.y !== undefined && deck_ref.current) {
        let deck_inst = deck_ref.current?.deck || deck_ref.current
        let viewports = deck_inst?.getViewports ? deck_inst.getViewports() : []
        let vp = viewports[0]
        if (vp && typeof vp.unproject === 'function') {
          try {
            let pt = vp.unproject([info.x, info.y], { targetZ: 0 })
            if (pt && Number.isFinite(pt[0]) && Number.isFinite(pt[1])) {
              x_coord = pt[0]
              y_coord = pt[1]
            }
          } catch {
            // Ignore unproject calculation errors
          }
        }
      }

      let click_lng: number | null = x_coord
      let click_lat: number | null = y_coord
      if (x_coord !== null && y_coord !== null && projection === 'EqualEarth') {
        let inv = invertEqualEarth(x_coord, y_coord)
        click_lng = inv[0]
        click_lat = inv[1]
      }
      let has_valid_geo = Boolean(
        click_lng !== null &&
        click_lat !== null &&
        Number.isFinite(click_lng) &&
        Number.isFinite(click_lat) &&
        click_lng >= -180 &&
        click_lng <= 180 &&
        click_lat >= -90 &&
        click_lat <= 90
      )

      let src_ev = arg1_event?.srcEvent
      let is_touch_event = Boolean(
        arg1_event?.pointerType === 'touch' ||
        src_ev?.pointerType === 'touch' ||
        (typeof src_ev?.type === 'string' && src_ev.type.startsWith('touch')) ||
        last_pointer_type_ref?.current === 'touch'
      )
      let is_touch_tap = Boolean(is_mobile || isMobileDesktopMode() || is_touch_event)
      let touch_scale = is_touch_tap ? getTouchCssPixelScale() : 1
      let disambiguation_radius = is_touch_tap
        ? Math.max(pick_radius, Math.round((MAP_CONFIG.touchDisambiguationRadius ?? 36)*touch_scale))
        : Math.max(pick_radius, MAP_CONFIG.desktopDisambiguationRadius ?? 4)
      let border_disambiguation_radius = is_touch_tap
        ? Math.round((MAP_CONFIG.touchBorderDisambiguationRadius ?? 18)*touch_scale)
        : 0

      let candidates = collectMapClickCandidates({
        border_disambiguation_radius,
        click_info: info,
        click_lat,
        click_lng,
        countries_mode,
        country_features,
        custom_vector_features,
        custom_vector_visible,
        deck_ref,
        disambiguation_radius,
        drawn_polygon_feature,
        effective_country_features,
        has_valid_geo,
        historical_borders_binary,
        historical_borders_dataset,
        historical_borders_features,
        is_historical_borders_active,
        is_mobile,
        is_rsna_active,
        is_subadmin_borders_active,
        is_touch_tap,
        pick_radius,
        projection,
        rsna_features,
        screen_x: info.x,
        screen_y: info.y,
        stadester_binary_attributes: stadester_pick_ctx_ref?.current?.binary_attributes,
        stadester_enabled,
        stadester_pick_table: stadester_pick_ctx_ref?.current?.pick_table ?? stadester_pick_table,
        stadester_points: stadester_pick_ctx_ref?.current?.points ?? stadester_points,
        t,
        unified_tiers,
      })

      let anchor_screen = (info.x !== undefined && info.y !== undefined && Number.isFinite(info.x) && Number.isFinite(info.y))
        ? { x: info.x, y: info.y }
        : null
      let anchor_coord: [number, number] | null = has_valid_geo
        ? [click_lng!, click_lat!]
        : (candidates[0]?.coord || null)

      if (candidates.length >= 2) {
        if (anchor_screen)
          set_cursor_pos(anchor_screen)
        if (on_set_disambiguation) {
          on_set_disambiguation({
            anchorCoord: anchor_coord,
            anchorScreen: anchor_screen || { x: 0, y: 0 },
            candidates,
          })
        }
        return
      }

      if (on_set_disambiguation)
        on_set_disambiguation(null)

      if (candidates.length === 1) {
        let allow_direct_iso3_mask = Boolean(countries_mode && !is_historical_borders_active && !is_subadmin_borders_active)
        let is_sole_iso3_mask = candidates[0].kind === 'country' && isIso3MaskFeature(candidates[0].feature)
        if (!is_sole_iso3_mask || allow_direct_iso3_mask) {
          if (on_resolve_candidate)
            on_resolve_candidate(candidates[0], anchor_coord, anchor_screen)
          return
        }
      }

      if (x_coord === null || y_coord === null)
        return

      let insp = sample_raster_at(x_coord, y_coord)
      set_inspect_data(insp)
      if (anchor_screen)
        set_cursor_pos(anchor_screen)
      if (on_inspect)
        on_inspect(insp)
    },
    [
      countries_mode,
      country_features,
      custom_vector_features,
      custom_vector_visible,
      deck_ref,
      drawn_polygon_feature,
      effective_country_features,
      handleMapClick,
      historical_borders_binary,
      historical_borders_dataset,
      historical_borders_features,
      is_drawing,
      is_historical_borders_active,
      is_mobile,
      is_rsna_active,
      is_subadmin_borders_active,
      last_pointer_type_ref,
      on_inspect,
      on_resolve_candidate,
      on_set_disambiguation,
      pick_radius,
      projection,
      rsna_features,
      sample_raster_at,
      set_cursor_pos,
      set_inspect_data,
      stadester_enabled,
      stadester_pick_ctx_ref,
      stadester_pick_table,
      stadester_points,
      suppress_post_draw_click_until_ref,
      t,
      unified_tiers,
    ]
  )

  //Return statement
  return {
    handle_click,
    handle_hover,
    hover_raf_ref,
    is_interacting_ref,
    pending_pointer_pos_ref,
    pending_touch_pos_ref,
    sample_pointer_at,
    sample_raster_at,
    touch_pick_raf_ref,
  }
}
