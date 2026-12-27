import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  CityFullRecord,
  CityPoint,
  ProjectionType,
} from '@framework/geopng/types.ts'
import type { CountryFeature } from '@framework/geopng/polygon_binning.ts'
import type { HistoricalBorderFeature } from '@server/AtlasBordersService'
import { getBinaryFeatureString, getBinaryIdMap, materializeBinaryFeature, type SubadminBinarySlice } from '@framework/atlas/dvsb_format.ts'
import { projectEqualEarth } from '@framework/geopng/equal_earth.ts'
import { projectLngLatToScreen } from '@framework/geopng/polygon_draw_tool.ts'
import {
  calculateSelectedCityAnchor,
  calculateSelectedHistoricalAnchor,
  type MapDetailsNavEntry,
} from './map_viewer_anchors.ts'
import { getMapPositionLocked } from './use_map_view_state.ts'

export interface UseMapViewerDetailsNavOptions {
  custom_vector_features?: CountryFeature[]
  custom_vector_visible?: boolean
  deck_ref: React.RefObject<any>
  drawn_polygon_feature?: CountryFeature | null
  historical_borders_result: any
  is_drawing: boolean
  on_add_country?: (country: CountryFeature) => void
  on_clear_countries?: () => void
  on_clear_drawn_polygon?: () => void
  on_close_city_details?: () => void
  on_close_panel?: (arg0_id: string) => void
  on_edit_polygon?: (arg0_feature: CountryFeature) => void
  on_open_city_panel?: (arg0_city: CityPoint | CityFullRecord, arg1_coord?: [number, number] | null, arg2_screen?: { x: number; y: number } | null) => void
  on_open_country_panel?: (arg0_feature: HistoricalBorderFeature, arg1_coord?: [number, number] | null, arg2_screen?: { x: number; y: number } | null) => void
  on_select_city?: (city: CityPoint) => void
  on_select_country?: (country: CountryFeature | null) => void
  on_toggle_country?: (country: CountryFeature) => void
  proj_view_states: any
  projection: ProjectionType
  selected_city?: CityFullRecord | null
  selected_city_key?: string | null
  selected_countries?: CountryFeature[]
  selected_country?: CountryFeature | null
  set_proj_view_states: React.Dispatch<React.SetStateAction<any>>
  storage_sync_nonce?: number
  timeline_year?: number
}

/**
 * Hook to manage selected city/country details panels, screen anchor tracking, and navigation history.
 *
 * @param {UseMapViewerDetailsNavOptions} arg0_options
 *
 * @returns {object}
 */
export function useMapViewerDetailsNav (arg0_options: UseMapViewerDetailsNavOptions) {
  //Convert from parameters
  let custom_vector_features = arg0_options.custom_vector_features
  let custom_vector_visible = arg0_options.custom_vector_visible
  let deck_ref = arg0_options.deck_ref
  let drawn_polygon_feature = arg0_options.drawn_polygon_feature
  let historical_borders_result = arg0_options.historical_borders_result
  let historical_borders_data = historical_borders_result?.bordersData
  let is_drawing = arg0_options.is_drawing
  let on_add_country = arg0_options.on_add_country
  let on_clear_countries = arg0_options.on_clear_countries
  let on_clear_drawn_polygon = arg0_options.on_clear_drawn_polygon
  let on_close_city_details = arg0_options.on_close_city_details
  let on_close_panel = arg0_options.on_close_panel
  let on_edit_polygon = arg0_options.on_edit_polygon
  let on_open_city_panel = arg0_options.on_open_city_panel
  let on_open_country_panel = arg0_options.on_open_country_panel
  let on_select_city = arg0_options.on_select_city
  let on_select_country = arg0_options.on_select_country
  let on_toggle_country = arg0_options.on_toggle_country
  let proj_view_states = arg0_options.proj_view_states
  let projection = arg0_options.projection
  let selected_city = arg0_options.selected_city
  let selected_city_key = arg0_options.selected_city_key
  let selected_countries = arg0_options.selected_countries
  let selected_country = arg0_options.selected_country
  let set_proj_view_states = arg0_options.set_proj_view_states
  let storage_sync_nonce = arg0_options.storage_sync_nonce ?? 0
  let timeline_year = arg0_options.timeline_year

  //Declare local instance variables
  let [active_panel_type, set_active_panel_type] = useState<'city' | 'country' | null>(null)
  let last_auto_opened_drawn_id_ref = useRef<string | null>(null)
  let last_centered_city_key_ref = useRef<string | null>(null)
  let [nav_history, set_nav_history] = useState<MapDetailsNavEntry[]>([])
  let prev_storage_sync_nonce_ref = useRef<number>(storage_sync_nonce)
  let [selected_city_anchor_coord, set_selected_city_anchor_coord] = useState<[number, number] | null>(null)
  let [selected_city_anchor_screen, set_selected_city_anchor_screen] = useState<{ x: number; y: number } | null>(null)
  let [selected_historical_anchor_coord, set_selected_historical_anchor_coord] = useState<[number, number] | null>(null)
  let [selected_historical_anchor_screen, set_selected_historical_anchor_screen] = useState<{ x: number; y: number } | null>(null)
  let [selected_historical_feature, set_selected_historical_feature] = useState<HistoricalBorderFeature | null>(null)
  let suppressed_import_city_key_ref = useRef<string | null>(null)

  //Function body
  let center_on_coordinates = useCallback(
    (arg0_lon: number, arg1_lat: number) => {
      let c_lat = arg1_lat
      let c_lon = arg0_lon

      if (!Number.isFinite(c_lon) || !Number.isFinite(c_lat) || getMapPositionLocked())
        return

      set_proj_view_states((arg0_prev: any) => {
        let current = arg0_prev[projection] || {}
        let updated: any

        if (projection === 'EqualEarth') {
          let proj = projectEqualEarth(c_lon, c_lat)
          updated = { ...current, target: [proj[0], proj[1], 0] }
        } else if (projection === 'Equirectangular') {
          updated = { ...current, target: [c_lon, c_lat, 0] }
        } else if (projection === 'Mercator') {
          updated = { ...current, latitude: Math.max(-85, Math.min(85, c_lat)), longitude: c_lon }
        } else {
          updated = { ...current, latitude: c_lat, longitude: c_lon }
        }

        return { ...arg0_prev, [projection]: updated }
      })
    },
    [projection, set_proj_view_states]
  )

  let handle_center_selected_city = useCallback(() => {
    let c_lat: number | undefined
    let c_lon: number | undefined

    if (selected_city_anchor_coord && Number.isFinite(selected_city_anchor_coord[0]) && Number.isFinite(selected_city_anchor_coord[1])) {
      c_lon = selected_city_anchor_coord[0]
      c_lat = selected_city_anchor_coord[1]
    } else if (selected_city) {
      let city_coords = (selected_city as any).coords
      let city_raw = (selected_city as any).rawCoords

      if (city_raw && Number.isFinite(city_raw[0]) && Number.isFinite(city_raw[1])) {
        c_lon = city_raw[0]
        c_lat = city_raw[1]
      } else if (city_coords && Number.isFinite(city_coords[0]) && Number.isFinite(city_coords[1])) {
        if (Math.abs(city_coords[0]) > 90 && Math.abs(city_coords[1]) <= 90) {
          c_lon = city_coords[0]
          c_lat = city_coords[1]
        } else {
          c_lat = city_coords[0]
          c_lon = city_coords[1]
        }
      }
    }

    if (c_lon !== undefined && c_lat !== undefined)
      center_on_coordinates(c_lon, c_lat)
  }, [center_on_coordinates, selected_city, selected_city_anchor_coord])

  let selected_city_anchor = useMemo(() => {
    return calculateSelectedCityAnchor({
      deck_ref,
      proj_view_states,
      projection,
      selected_city,
      selected_city_anchor_coord,
    })
  }, [deck_ref, proj_view_states, projection, selected_city, selected_city_anchor_coord])

  let selected_historical_anchor = useMemo(() => {
    return calculateSelectedHistoricalAnchor({
      deck_ref,
      proj_view_states,
      projection,
      selected_historical_anchor_coord,
      selected_historical_feature,
    })
  }, [deck_ref, proj_view_states, projection, selected_historical_anchor_coord, selected_historical_feature])

  let handle_close_all_details = useCallback(() => {
    set_nav_history([])
    set_active_panel_type(null)
    set_selected_city_anchor_coord(null)
    set_selected_city_anchor_screen(null)
    set_selected_historical_feature(null)
    set_selected_historical_anchor_coord(null)
    set_selected_historical_anchor_screen(null)
    if (on_close_city_details)
      on_close_city_details()
    if (on_clear_countries)
      on_clear_countries()
    else if (on_select_country)
      on_select_country(null)
  }, [on_clear_countries, on_close_city_details, on_select_country])

  let handle_clear_polygon = useCallback(() => {
    if (on_close_panel)
      on_close_panel('country:drawn_polygon')
    if (on_clear_drawn_polygon)
      on_clear_drawn_polygon()
    handle_close_all_details()
  }, [on_clear_drawn_polygon, on_close_panel, handle_close_all_details])

  let handle_edit_polygon = useCallback((arg0_feat: CountryFeature) => {
    if (on_close_panel)
      on_close_panel('country:drawn_polygon')
    if (on_edit_polygon)
      on_edit_polygon(arg0_feat)
    handle_close_all_details()
  }, [on_close_panel, on_edit_polygon, handle_close_all_details])

  let handle_nav_back = useCallback(() => {
    if (nav_history.length === 0)
      return

    let last_index = nav_history.length - 1
    let previous_entry = nav_history[last_index]
    set_nav_history((arg0_prev) => arg0_prev.slice(0, -1))

    if (previous_entry.type === 'city') {
      set_selected_historical_feature(null)
      set_selected_historical_anchor_coord(null)
      set_selected_historical_anchor_screen(null)
      set_active_panel_type('city')
      set_selected_city_anchor_coord(previous_entry.anchorCoord || null)
      set_selected_city_anchor_screen(previous_entry.anchorScreen || null)
      if (previous_entry.city && on_select_city)
        on_select_city(previous_entry.city as CityPoint)
    } else if (previous_entry.type === 'country') {
      set_selected_city_anchor_coord(null)
      set_selected_city_anchor_screen(null)
      if (on_close_city_details)
        on_close_city_details()
      set_active_panel_type('country')
      if (previous_entry.countryFeature) {
        set_selected_historical_feature(previous_entry.countryFeature)
        set_selected_historical_anchor_coord(previous_entry.anchorCoord || null)
        set_selected_historical_anchor_screen(previous_entry.anchorScreen || null)
        if (on_select_country)
          on_select_country(previous_entry.countryFeature as unknown as CountryFeature)
        else if (on_toggle_country)
          on_toggle_country(previous_entry.countryFeature as unknown as CountryFeature)
      }
    }
  }, [nav_history, on_close_city_details, on_select_city, on_select_country, on_toggle_country])

  let handle_select_city_from_country = useCallback(
    (arg0_city: CityPoint) => {
      let city = arg0_city
      let city_anchor_coord: [number, number] | null = null

      if ((city as any).rawCoords && Number.isFinite((city as any).rawCoords[0]) && Number.isFinite((city as any).rawCoords[1])) {
        city_anchor_coord = [(city as any).rawCoords[0], (city as any).rawCoords[1]]
      } else if (city.coords && Number.isFinite(city.coords[0]) && Number.isFinite(city.coords[1])) {
        if (Math.abs(city.coords[0]) > 90 && Math.abs(city.coords[1]) <= 90) {
          city_anchor_coord = [city.coords[0], city.coords[1]]
        } else {
          city_anchor_coord = [city.coords[1], city.coords[0]]
        }
      }

      if (selected_historical_feature) {
        set_nav_history((arg0_prev) => [
          ...arg0_prev,
          {
            anchorCoord: selected_historical_anchor_coord || null,
            anchorScreen: selected_historical_anchor_screen || null,
            countryFeature: selected_historical_feature,
            type: 'country',
          },
        ])
      }
      set_active_panel_type('city')
      set_selected_city_anchor_coord(city_anchor_coord)
      set_selected_city_anchor_screen(null)

      if (city_anchor_coord)
        center_on_coordinates(city_anchor_coord[0], city_anchor_coord[1])

      if (on_open_city_panel)
        on_open_city_panel(city, city_anchor_coord, null)
      if (on_select_city)
        on_select_city(city)
    },
    [center_on_coordinates, on_open_city_panel, on_select_city, selected_historical_anchor_coord, selected_historical_anchor_screen, selected_historical_feature]
  )

  let handle_select_country_from_city = useCallback(
    (arg0_state_id?: number | string, arg0_country_name?: string) => {
      let country_name = arg0_country_name
      let state_id = arg0_state_id

      let applyTargetFeature = (arg0_feat: HistoricalBorderFeature) => {
        let feat = arg0_feat
        set_nav_history((arg0_prev) => [
          ...arg0_prev,
          {
            anchorCoord: selected_city_anchor_coord || null,
            anchorScreen: selected_city_anchor_screen || selected_city_anchor || null,
            city: selected_city,
            cityKey: selected_city_key,
            type: 'city',
          },
        ])
        set_active_panel_type('country')
        set_selected_historical_feature(feat)
        if (selected_city_anchor_coord) {
          set_selected_historical_anchor_coord(selected_city_anchor_coord)
        }
        if (selected_city_anchor_screen || selected_city_anchor) {
          set_selected_historical_anchor_screen(selected_city_anchor_screen || selected_city_anchor || null)
        }
        if (on_open_country_panel) {
          on_open_country_panel(
            feat,
            selected_city_anchor_coord || null,
            selected_city_anchor_screen || selected_city_anchor || null
          )
        }
        if (on_add_country)
          on_add_country(feat as unknown as CountryFeature)
        else if (on_toggle_country)
          on_toggle_country(feat as unknown as CountryFeature)
        else if (on_select_country)
          on_select_country(feat as unknown as CountryFeature)
      }

      let found: HistoricalBorderFeature | undefined
      let bin_slice: SubadminBinarySlice | undefined = historical_borders_data?.binary
      if (bin_slice && bin_slice.feature_count > 0) {
        if (country_name) {
          let c_norm = country_name.toLowerCase().trim()
          let fallback_idx = -1
          for (let i = 0; i < bin_slice.feature_count; i++) {
            let nm = getBinaryFeatureString(bin_slice, i, 1).toLowerCase().trim()
            if (nm === c_norm) {
              if (bin_slice.feature_adm_levels[i] === 0) {
                found = materializeBinaryFeature(bin_slice, i) || undefined
                break
              }
              if (fallback_idx < 0)
                fallback_idx = i
            }
          }
          if (!found && fallback_idx >= 0)
            found = materializeBinaryFeature(bin_slice, fallback_idx) || undefined
        }
        if (!found && state_id !== undefined && state_id !== null) {
          let sid_str = String(state_id).replace(/^naissance_/, '')
          let id_idx = getBinaryIdMap(bin_slice).get(sid_str)
          if (id_idx !== undefined && bin_slice.feature_adm_levels[id_idx] === 0)
            found = materializeBinaryFeature(bin_slice, id_idx) || undefined
          if (!found) {
            let sid_num = Number(sid_str)
            if (Number.isFinite(sid_num)) {
              for (let i = 0; i < bin_slice.feature_count; i++) {
                if (bin_slice.feature_adm_levels[i] === 0 && bin_slice.state_ids[i] === sid_num) {
                  found = materializeBinaryFeature(bin_slice, i) || undefined
                  break
                }
              }
            }
          }
          if (!found && id_idx !== undefined)
            found = materializeBinaryFeature(bin_slice, id_idx) || undefined
        }
      }
      if (!found && historical_borders_data?.features) {
        let all_f = historical_borders_data.features
        if (country_name) {
          let c_norm = country_name.toLowerCase().trim()
          found = all_f.find((arg0_f: any) => {
            let nm = (arg0_f.properties?.name || '').toLowerCase().trim()
            let nml = (arg0_f.properties?.name_long || '').toLowerCase().trim()
            return nm === c_norm || nml === c_norm
          })
        }
        if (!found && state_id !== undefined && state_id !== null) {
          let sid_str = String(state_id).replace(/^naissance_/, '')
          found = all_f.find((arg0_f: any) => {
            let fid = String(arg0_f.id || arg0_f.properties?.id || '').replace(/^naissance_/, '')
            let f_state_id = arg0_f.properties?.state_id !== undefined ? String(arg0_f.properties.state_id) : ''
            return (fid && fid === sid_str) || (f_state_id && f_state_id === sid_str)
          })
        }
        if (!found && country_name) {
          let c_norm = country_name.toLowerCase().trim()
          found = all_f.find((arg0_f: any) => {
            let nm = (arg0_f.properties?.name || '').toLowerCase().trim()
            let nml = (arg0_f.properties?.name_long || '').toLowerCase().trim()
            return nm.includes(c_norm) || c_norm.includes(nm)
          })
        }
        if (!found && state_id !== undefined && state_id !== null) {
          let sid_num = Number(state_id)
          found = all_f.find((arg0_f: any) => arg0_f.properties?.gwcode === sid_num)
        }
      }

      if (found) {
        applyTargetFeature(found)
      } else if (state_id !== undefined || country_name) {
        let params = new URLSearchParams()
        if (timeline_year !== undefined)
          params.set('year', String(timeline_year))
        if (state_id !== undefined && state_id !== null)
          params.set('state_id', String(state_id))
        if (country_name)
          params.set('name', country_name)

        fetch(`/api/atlas/border?${params.toString()}`)
          .then((arg0_res) => (arg0_res.ok ? arg0_res.json() : null))
          .then((arg0_data) => {
            if (arg0_data && (arg0_data.geometry || arg0_data.properties))
              applyTargetFeature(arg0_data)
          })
          .catch((arg0_err) => {
            console.error('[MapViewer] Failed to request border info:', arg0_err)
          })
      }
    },
    [historical_borders_data, on_add_country, on_open_country_panel, on_select_country, on_toggle_country, selected_city, selected_city_anchor, selected_city_anchor_coord, selected_city_anchor_screen, selected_city_key, timeline_year]
  )

  let handle_map_select_city = useCallback(
    (arg0_city: CityPoint, arg1_coord?: [number, number], arg2_screen_x?: number, arg3_screen_y?: number) => {
      let city = arg0_city
      let coord = arg1_coord
      let screen_x = arg2_screen_x
      let screen_y = arg3_screen_y

      if (is_drawing)
        return

      let city_anchor_coord: [number, number] | null = null
      if (coord && Number.isFinite(coord[0]) && Number.isFinite(coord[1])) {
        city_anchor_coord = [coord[0], coord[1]]
      } else if ((city as any).rawCoords && Number.isFinite((city as any).rawCoords[0]) && Number.isFinite((city as any).rawCoords[1])) {
        city_anchor_coord = [(city as any).rawCoords[0], (city as any).rawCoords[1]]
      } else if (city.coords && Number.isFinite(city.coords[0]) && Number.isFinite(city.coords[1])) {
        if (Math.abs(city.coords[0]) > 90 && Math.abs(city.coords[1]) <= 90) {
          city_anchor_coord = [city.coords[0], city.coords[1]]
        } else {
          city_anchor_coord = [city.coords[1], city.coords[0]]
        }
      }

      let screen_pt = (screen_x !== undefined && screen_y !== undefined && Number.isFinite(screen_x) && Number.isFinite(screen_y))
        ? { x: screen_x, y: screen_y }
        : null

      set_nav_history([])
      set_active_panel_type('city')
      set_selected_city_anchor_coord(city_anchor_coord)
      set_selected_city_anchor_screen(screen_pt)
      if (on_open_city_panel)
        on_open_city_panel(city, city_anchor_coord, screen_pt)
      if (on_select_city)
        on_select_city(city)
    },
    [is_drawing, on_open_city_panel, on_select_city]
  )

  useEffect(() => {
    if (!selected_countries || selected_countries.length === 0) {
      if (!selected_country && active_panel_type !== 'country')
        set_selected_historical_feature(null)
    }
  }, [selected_countries, selected_country, active_panel_type])

  useEffect(() => {
    if (selected_city && !selected_historical_feature && !active_panel_type) {
      set_active_panel_type('city')
    } else if (!selected_city && active_panel_type === 'city' && nav_history.length === 0) {
      set_active_panel_type(null)
    }
  }, [selected_city, selected_historical_feature, active_panel_type, nav_history.length])

  useEffect(() => {
    if (!selected_historical_feature && active_panel_type === 'country' && nav_history.length === 0) {
      set_active_panel_type(null)
    }
  }, [selected_historical_feature, active_panel_type, nav_history.length])

  useEffect(() => {
    if (is_drawing) {
      set_selected_historical_feature(null)
      set_active_panel_type(null)
    }
  }, [is_drawing])

  useEffect(() => {
    if (!drawn_polygon_feature) {
      if (last_auto_opened_drawn_id_ref.current !== null && on_close_panel)
        on_close_panel('country:drawn_polygon')
      last_auto_opened_drawn_id_ref.current = null
      return
    }

    if (!is_drawing) {
      let drawn_id = String(drawn_polygon_feature.id || drawn_polygon_feature.properties?.id || 'drawn_polygon')
      if (last_auto_opened_drawn_id_ref.current === drawn_id)
        return
      last_auto_opened_drawn_id_ref.current = drawn_id

      let hist_feat = drawn_polygon_feature as unknown as HistoricalBorderFeature
      set_selected_historical_feature(hist_feat)
      set_active_panel_type('country')
      let coord: [number, number] | null = null
      let screen_pt: { x: number; y: number } | null = null
      if (drawn_polygon_feature.geometry?.coordinates?.[0]?.[0]) {
        let first_pt = drawn_polygon_feature.geometry.coordinates[0][0]
        coord = [first_pt[0], first_pt[1]]
        set_selected_historical_anchor_coord(coord)
        if (deck_ref.current) {
          let screen = projectLngLatToScreen([first_pt[0], first_pt[1]], deck_ref.current, projection)
          if (screen) {
            screen_pt = { x: screen[0], y: screen[1] }
            set_selected_historical_anchor_screen(screen_pt)
          }
        }
      }
      if (on_open_country_panel)
        on_open_country_panel(hist_feat, coord, screen_pt)
    }
  }, [drawn_polygon_feature, is_drawing, projection, deck_ref, on_close_panel, on_open_country_panel])

  useEffect(() => {
    if (selected_historical_feature && !selected_historical_feature.properties?.is_drawn && historical_borders_result.bordersData) {
      let current_id = selected_historical_feature.id || selected_historical_feature.properties?.id
      let current_name = selected_historical_feature.properties?.name
      let clean_current_id = (current_id !== undefined && current_id !== null)
        ? String(current_id).replace(/^(naissance_|detailed_|defacto_|dejure_)/, '')
        : ''

      let updated_feat: HistoricalBorderFeature | undefined
      let bin_slice: SubadminBinarySlice | undefined = historical_borders_result.bordersData?.binary
      if (bin_slice && clean_current_id) {
        let f_idx = getBinaryIdMap(bin_slice).get(clean_current_id)
        if (f_idx !== undefined)
          updated_feat = materializeBinaryFeature(bin_slice, f_idx) || undefined
      } else if (Array.isArray(historical_borders_result.bordersData.features)) {
        updated_feat = historical_borders_result.bordersData.features.find(
          (arg0_f: any) => {
            let f_id = arg0_f.id || arg0_f.properties?.id
            let clean_f_id = (f_id !== undefined && f_id !== null)
              ? String(f_id).replace(/^naissance_/, '')
              : ''
            if (clean_current_id && clean_f_id && clean_current_id === clean_f_id)
              return true
            if (current_name && arg0_f.properties?.name && arg0_f.properties.name === current_name)
              return true
            return false
          }
        )
      }
      if (updated_feat && updated_feat !== selected_historical_feature) {
        let is_same_identity =
          updated_feat.id === selected_historical_feature.id &&
          updated_feat.properties?.name === selected_historical_feature.properties?.name &&
          updated_feat.geometry === selected_historical_feature.geometry

        set_selected_historical_feature(updated_feat)
        if (!is_same_identity) {
          if (on_add_country) {
            on_add_country(updated_feat as unknown as CountryFeature)
          } else if (on_select_country) {
            on_select_country(updated_feat as unknown as CountryFeature)
          } else if (on_toggle_country) {
            on_toggle_country(updated_feat as unknown as CountryFeature)
          }
        }
      }
    }
  }, [selected_historical_feature, historical_borders_result.bordersData, on_add_country, on_select_country, on_toggle_country])

  useEffect(() => {
    if (!selected_historical_feature || !selected_historical_feature.properties?.is_custom || selected_historical_feature.properties?.is_drawn)
      return

    let clearCustomSelection = () => {
      set_selected_historical_feature(null)
      let has_non_custom = Boolean(selected_countries?.some((arg0_c) => !arg0_c.properties?.is_custom || arg0_c.properties?.is_drawn))
      if (!has_non_custom) {
        if (on_clear_countries) {
          on_clear_countries()
        } else if (on_select_country) {
          on_select_country(null)
        }
      } else if (on_toggle_country) {
        on_toggle_country(selected_historical_feature as unknown as CountryFeature)
      }
    }

    if (!custom_vector_visible || !custom_vector_features || custom_vector_features.length === 0) {
      clearCustomSelection()
      return
    }

    let current_id = selected_historical_feature.id || selected_historical_feature.properties?.id
    let clean_current_id = (current_id !== undefined && current_id !== null)
      ? String(current_id).replace(/^naissance_/, '')
      : ''

    let updated_feat = custom_vector_features.find((arg0_f: any) => {
      let f_id = arg0_f.id || arg0_f.properties?.id
      let clean_f_id = (f_id !== undefined && f_id !== null)
        ? String(f_id).replace(/^naissance_/, '')
        : ''
      return Boolean(clean_current_id && clean_f_id && clean_current_id === clean_f_id)
    })

    if (!updated_feat) {
      clearCustomSelection()
      return
    }

    if (updated_feat !== selected_historical_feature) {
      let is_same_identity =
        updated_feat.id === selected_historical_feature.id &&
        updated_feat.properties?.name === selected_historical_feature.properties?.name &&
        updated_feat.geometry === selected_historical_feature.geometry

      set_selected_historical_feature(updated_feat as unknown as HistoricalBorderFeature)
      if (!is_same_identity) {
        if (on_select_country) {
          on_select_country(updated_feat)
        } else if (on_toggle_country) {
          on_toggle_country(updated_feat)
        }
      }
    }
  }, [
    custom_vector_features,
    custom_vector_visible,
    on_clear_countries,
    on_select_country,
    on_toggle_country,
    selected_countries,
    selected_historical_feature,
  ])

  useEffect(() => {
    if (prev_storage_sync_nonce_ref.current !== storage_sync_nonce) {
      prev_storage_sync_nonce_ref.current = storage_sync_nonce
      suppressed_import_city_key_ref.current = selected_city_key || null
    }
  }, [selected_city_key, storage_sync_nonce])

  useEffect(() => {
    if (selected_city && selected_city.key && selected_city.key !== last_centered_city_key_ref.current) {
      last_centered_city_key_ref.current = selected_city.key

      let c_lat: number | undefined
      let c_lon: number | undefined
      let city_coords = (selected_city as any).coords
      let city_raw = (selected_city as any).rawCoords

      if (city_raw && Number.isFinite(city_raw[0]) && Number.isFinite(city_raw[1])) {
        c_lon = city_raw[0]
        c_lat = city_raw[1]
      } else if (city_coords && Number.isFinite(city_coords[0]) && Number.isFinite(city_coords[1])) {
        if (Math.abs(city_coords[0]) > 90 && Math.abs(city_coords[1]) <= 90) {
          c_lon = city_coords[0]
          c_lat = city_coords[1]
        } else {
          c_lat = city_coords[0]
          c_lon = city_coords[1]
        }
      }

      let anchor_coord: [number, number] | null = (c_lon !== undefined && c_lat !== undefined) ? [c_lon, c_lat] : null
      let skip_import_auto_center = Boolean(
        selected_city.key && suppressed_import_city_key_ref.current === selected_city.key
      )
      if (skip_import_auto_center)
        suppressed_import_city_key_ref.current = null
      if (!selected_city_anchor_screen && anchor_coord) {
        set_selected_city_anchor_coord(anchor_coord)
        if (!skip_import_auto_center)
          center_on_coordinates(anchor_coord[0], anchor_coord[1])
      }
      if (on_open_city_panel)
        on_open_city_panel(selected_city, anchor_coord, null)
    } else if (!selected_city) {
      last_centered_city_key_ref.current = null
    }
  }, [selected_city, selected_city_anchor_screen, center_on_coordinates, on_open_city_panel])

  //Return statement
  return {
    active_panel_type,
    center_on_coordinates,
    handle_center_selected_city,
    handle_clear_polygon,
    handle_close_all_details,
    handle_edit_polygon,
    handle_map_select_city,
    handle_nav_back,
    handle_select_city_from_country,
    handle_select_country_from_city,
    nav_history,
    selected_city_anchor,
    selected_city_anchor_coord,
    selected_city_anchor_screen,
    selected_historical_anchor,
    selected_historical_anchor_coord,
    selected_historical_anchor_screen,
    selected_historical_feature,
    set_active_panel_type,
    set_nav_history,
    set_selected_city_anchor_coord,
    set_selected_city_anchor_screen,
    set_selected_historical_anchor_coord,
    set_selected_historical_anchor_screen,
    set_selected_historical_feature,
  }
}
