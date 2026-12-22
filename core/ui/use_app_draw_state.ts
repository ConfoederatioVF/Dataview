import { useCallback, useMemo, useRef, useState } from 'react'
import {
  CountryFeature,
} from '@framework/geopng/polygon_binning.ts'
import {
  CustomVectorDataset,
  parseCustomVectorText,
  sliceCustomVectorDataset,
} from '@framework/geopng/custom_vector_service.ts'
import { createDrawnPolygonFeature } from '@framework/geopng/polygon_draw_tool.ts'
import type { MapModeItem } from '@framework/geopng/types.ts'

export interface UseAppDrawStateOptions {
  initial_countries_mode?: boolean
  initial_custom_vector_visible?: boolean
  set_inspect_data: React.Dispatch<React.SetStateAction<any>>
  set_map_modes?: React.Dispatch<React.SetStateAction<MapModeItem[]>>
  set_selected_city_key: React.Dispatch<React.SetStateAction<string | null>>
  timeline_year: number
}

/**
 * Checks whether two CountryFeatures reference the exact same geopolitical polygon entity.
 *
 * @param {CountryFeature} arg0_a
 * @param {CountryFeature} arg1_b
 *
 * @returns {boolean}
 */
export function matchesCountryFeature (arg0_a: CountryFeature, arg1_b: CountryFeature): boolean {
  //Convert from parameters
  let a = arg0_a
  let b = arg1_b

  //Guard clauses
  if (a === b)
    return true

  let a_id = (a.id !== undefined && a.id !== null)
    ? String(a.id).replace(/^(naissance_|detailed_|defacto_|dejure_)/, '').trim()
    : (a.properties?.id !== undefined && a.properties?.id !== null ? String(a.properties.id).replace(/^(naissance_|detailed_|defacto_|dejure_)/, '').trim() : '')
  let b_id = (b.id !== undefined && b.id !== null)
    ? String(b.id).replace(/^(naissance_|detailed_|defacto_|dejure_)/, '').trim()
    : (b.properties?.id !== undefined && b.properties?.id !== null ? String(b.properties.id).replace(/^(naissance_|detailed_|defacto_|dejure_)/, '').trim() : '')

  if (a_id && b_id && a_id === b_id)
    return true
  let a_name = (a.properties?.name || '').toLowerCase().trim()
  let b_name = (b.properties?.name || '').toLowerCase().trim()
  if (a_name && b_name && a_name === b_name)
    return true
  if (a.properties?.iso_a3 && a.properties.iso_a3 !== '-99' && a.properties.iso_a3 === b.properties?.iso_a3)
    return true

  //Return statement
  return false
}


/**
 * Hook to manage custom vector files, user polygon drawing state, and country selection perimeters.
 *
 * @param {UseAppDrawStateOptions} arg0_options
 *
 * @returns {object}
 */
export function useAppDrawState (arg0_options: UseAppDrawStateOptions) {
  //Convert from parameters
  let initial_countries_mode = Boolean(arg0_options.initial_countries_mode)
  let initial_custom_vector_visible = arg0_options.initial_custom_vector_visible !== undefined
    ? Boolean(arg0_options.initial_custom_vector_visible)
    : true
  let set_inspect_data = arg0_options.set_inspect_data
  let set_map_modes = arg0_options.set_map_modes
  let set_selected_city_key = arg0_options.set_selected_city_key
  let timeline_year = arg0_options.timeline_year

  //Declare local instance variables
  let [countries_mode, set_countries_mode] = useState<boolean>(initial_countries_mode)
  let [cursor_lng_lat, set_cursor_lng_lat] = useState<[number, number] | null>(null)
  let [custom_vector_dataset, set_custom_vector_dataset] = useState<CustomVectorDataset | null>(null)
  let [custom_vector_visible, set_custom_vector_visible] = useState<boolean>(initial_custom_vector_visible)
  let [draw_points, set_draw_points] = useState<[number, number][]>([])
  let draw_points_ref = useRef<[number, number][]>(draw_points)
  draw_points_ref.current = draw_points
  let [drawn_polygon_feature, set_drawn_polygon_feature] = useState<CountryFeature | null>(null)
  let [hovered_country, set_hovered_country] = useState<CountryFeature | null>(null)
  let [is_drawing, set_is_drawing] = useState<boolean>(false)
  let is_drawing_ref = useRef<boolean>(is_drawing)
  is_drawing_ref.current = is_drawing
  let [is_editing_shape, set_is_editing_shape] = useState<boolean>(false)
  let [selected_countries, set_selected_countries] = useState<CountryFeature[]>([])

  //Function body
  let active_countries = useMemo<CountryFeature[]>(() => {
    if (selected_countries.length > 0)
      return selected_countries
    return []
  }, [selected_countries])

  let custom_vector_features = useMemo<CountryFeature[]>(() => {
    if (!custom_vector_dataset)
      return []
    return sliceCustomVectorDataset(custom_vector_dataset, timeline_year)
  }, [custom_vector_dataset, timeline_year])

  let handle_upload_custom_vector = useCallback(
    (arg0_file: File) => {
      let file = arg0_file
      let reader = new FileReader()

      reader.onload = (arg0_e) => {
        let text = arg0_e.target?.result
        if (typeof text === 'string') {
          try {
            let dataset = parseCustomVectorText(text, file.name)
            set_hovered_country((arg0_prev) => ((arg0_prev?.properties?.is_custom && !arg0_prev?.properties?.is_drawn) ? null : arg0_prev))
            set_selected_countries((arg0_prev) => {
              let filtered = arg0_prev.filter((arg0_f) => !(arg0_f.properties?.is_custom && !arg0_f.properties?.is_drawn))
              return (filtered.length === arg0_prev.length) ? arg0_prev : filtered
            })
            set_custom_vector_dataset(dataset)
            set_custom_vector_visible(true)
          } catch (arg0_err) {
            console.error('[CustomVector] Failed to parse file:', arg0_err)
          }
        }
      }
      reader.readAsText(file)
    },
    []
  )

  let handle_remove_custom_vector = useCallback(() => {
    set_custom_vector_dataset(null)
    set_hovered_country((arg0_prev) => ((arg0_prev?.properties?.is_custom && !arg0_prev?.properties?.is_drawn) ? null : arg0_prev))
    set_selected_countries((arg0_prev) => {
      let filtered = arg0_prev.filter((arg0_f) => !(arg0_f.properties?.is_custom && !arg0_f.properties?.is_drawn))
      return (filtered.length === arg0_prev.length) ? arg0_prev : filtered
    })
  }, [])

  let handle_select_country = useCallback(
    (arg0_c: CountryFeature | null) => {
      let c = arg0_c

      //Guard clauses
      if (is_drawing && c && !c.properties?.is_drawn)
        return

      if (!c) {
        set_selected_countries((arg0_prev) => (arg0_prev.length === 0 ? arg0_prev : []))
        set_inspect_data(null)
      } else {
        set_selected_countries((arg0_prev) => {
          if (c.properties?.is_drawn)
            return [c]
          if (arg0_prev.length === 1 && matchesCountryFeature(arg0_prev[0], c))
            return arg0_prev
          return [c]
        })
      }
    },
    [is_drawing, set_inspect_data]
  )

  let handle_toggle_country = useCallback(
    (arg0_c: CountryFeature) => {
      let c = arg0_c

      //Guard clauses
      if (is_drawing)
        return

      set_selected_countries((arg0_prev) => {
        let exists = arg0_prev.some((arg0_x) => matchesCountryFeature(arg0_x, c))
        if (exists)
          return arg0_prev.filter((arg0_x) => !matchesCountryFeature(arg0_x, c))

        return [...arg0_prev, c]
      })
    },
    [is_drawing]
  )

  let handle_add_country = useCallback(
    (arg0_c: CountryFeature) => {
      let c = arg0_c

      //Guard clauses
      if (is_drawing)
        return

      set_selected_countries((arg0_prev) => {
        let idx = arg0_prev.findIndex((arg0_x) => matchesCountryFeature(arg0_x, c))
        if (idx !== -1) {
          let next = arg0_prev.slice()
          next[idx] = c
          return next
        }
        return [...arg0_prev, c]
      })
    },
    [is_drawing]
  )

  let handle_deselect_country = useCallback(
    (arg0_c: CountryFeature | string, arg1_key?: string) => {
      let clean_target_key = typeof arg0_c === 'string'
        ? arg0_c.replace(/^(naissance_|detailed_|defacto_|dejure_)/, '').trim().toLowerCase()
        : (arg1_key ? String(arg1_key).replace(/^(naissance_|detailed_|defacto_|dejure_)/, '').trim().toLowerCase() : '')

      set_selected_countries((arg0_prev) => {
        let filtered = arg0_prev.filter((arg0_x) => {
          if (typeof arg0_c !== 'string' && matchesCountryFeature(arg0_x, arg0_c))
            return false
          if (clean_target_key) {
            let x_raw_id = arg0_x.id !== undefined && arg0_x.id !== null
              ? arg0_x.id
              : arg0_x.properties?.id
            let x_id = (x_raw_id !== undefined && x_raw_id !== null)
              ? String(x_raw_id).replace(/^(naissance_|detailed_|defacto_|dejure_)/, '').trim().toLowerCase()
              : ''
            let x_name = String(arg0_x.properties?.name || '').trim().toLowerCase()
            if ((x_id && x_id === clean_target_key) || (x_name && x_name === clean_target_key))
              return false
          }
          return true
        })
        return filtered.length === arg0_prev.length ? arg0_prev : filtered
      })
    },
    []
  )

  let handle_clear_countries = useCallback(() => {
    set_selected_countries((arg0_prev) => (arg0_prev.length === 0 ? arg0_prev : []))
    set_inspect_data(null)
  }, [set_inspect_data])

  let handle_toggle_countries_mode = useCallback(
    (arg0_enabled: boolean) => {
      let enabled = arg0_enabled
      set_countries_mode(enabled)
      if (set_map_modes) {
        set_map_modes((arg0_prev) =>
          arg0_prev.map((arg0_m) => (arg0_m.id === 'country_analysis' ? { ...arg0_m, active: enabled } : arg0_m))
        )
      }
    },
    [set_map_modes]
  )

  let handle_toggle_draw = useCallback(() => {
    set_is_editing_shape(false)
    set_is_drawing((arg0_prev) => {
      let next = !arg0_prev
      if (next) {
        set_cursor_lng_lat(null)
        set_draw_points([])
        set_drawn_polygon_feature(null)
        set_hovered_country(null)
        set_inspect_data(null)
        set_selected_city_key(null)
        set_selected_countries([])
      }
      return next
    })
  }, [set_inspect_data, set_selected_city_key])

  let handle_cancel_draw = useCallback(() => {
    set_cursor_lng_lat(null)
    set_draw_points([])
    set_is_drawing(false)
    set_is_editing_shape(false)
  }, [])

  let handle_add_draw_point = useCallback((arg0_pt: [number, number]) => {
    let pt = arg0_pt
    set_draw_points((arg0_prev) => [...arg0_prev, pt])
  }, [])

  let handle_move_draw_point = useCallback((arg0_index: number, arg1_pt: [number, number]) => {
    let index = arg0_index
    let pt = arg1_pt

    if (!Number.isFinite(pt[0]) || !Number.isFinite(pt[1]))
      return

    set_draw_points((arg0_prev) => {
      if (index < 0 || index >= arg0_prev.length)
        return arg0_prev
      let next = arg0_prev.slice()
      next[index] = [pt[0], pt[1]]
      return next
    })
  }, [])

  let handle_insert_draw_point = useCallback((arg0_index: number, arg1_pt: [number, number]) => {
    let index = arg0_index
    let pt = arg1_pt

    if (!Number.isFinite(pt[0]) || !Number.isFinite(pt[1]))
      return

    set_draw_points((arg0_prev) => {
      let next = arg0_prev.slice()
      next.splice(index, 0, [pt[0], pt[1]])
      return next
    })
  }, [])

  let handle_delete_draw_point = useCallback((arg0_index: number) => {
    let index = arg0_index

    set_draw_points((arg0_prev) => {
      if (is_editing_shape && arg0_prev.length <= 3)
        return arg0_prev
      if (index < 0 || index >= arg0_prev.length)
        return arg0_prev
      let next = arg0_prev.slice()
      next.splice(index, 1)
      return next
    })
  }, [is_editing_shape])

  let handle_delete_last_draw_point = useCallback(() => {
    set_draw_points((arg0_prev) => {
      if (is_editing_shape && arg0_prev.length <= 3)
        return arg0_prev
      return arg0_prev.slice(0, -1)
    })
  }, [is_editing_shape])

  let handle_edit_drawn_polygon = useCallback((arg0_feature?: CountryFeature) => {
    let feat = arg0_feature || drawn_polygon_feature

    if (!feat || !feat.geometry)
      return

    let coords: [number, number][] = []
    let geom: any = feat.geometry

    if (geom.type === 'Polygon' && Array.isArray(geom.coordinates) && geom.coordinates[0]) {
      let ring = geom.coordinates[0] as [number, number][]
      if (ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]) {
        coords = ring.slice(0, -1)
      } else {
        coords = ring.slice()
      }
    }

    set_draw_points(coords)
    set_drawn_polygon_feature(null)
    set_selected_countries((arg0_prev) => arg0_prev.filter((arg0_f) => !arg0_f.properties?.is_drawn))
    set_is_editing_shape(true)
    set_is_drawing(true)
  }, [drawn_polygon_feature])

  let handle_finish_draw = useCallback(() => {
    if (!is_drawing_ref.current || draw_points_ref.current.length < 3)
      return

    let points_snapshot = draw_points_ref.current
    is_drawing_ref.current = false
    draw_points_ref.current = []

    let polygon_feat = createDrawnPolygonFeature(points_snapshot)
    set_drawn_polygon_feature(polygon_feat)
    set_is_drawing(false)
    set_is_editing_shape(false)
    set_draw_points([])
    set_cursor_lng_lat(null)
    set_selected_countries([polygon_feat])
  }, [])

  let handle_clear_drawn_polygon = useCallback(() => {
    set_drawn_polygon_feature(null)
    set_is_editing_shape(false)
    set_selected_countries((arg0_prev) => arg0_prev.filter((arg0_f) => !arg0_f.properties?.is_drawn))
  }, [])

  //Return statement
  return {
    active_countries,
    countries_mode,
    cursor_lng_lat,
    custom_vector_dataset,
    custom_vector_features,
    custom_vector_visible,
    draw_points,
    drawn_polygon_feature,
    handle_add_country,
    handle_add_draw_point,
    handle_cancel_draw,
    handle_clear_countries,
    handle_clear_drawn_polygon,
    handle_delete_draw_point,
    handle_delete_last_draw_point,
    handle_deselect_country,
    handle_edit_drawn_polygon,
    handle_finish_draw,
    handle_insert_draw_point,
    handle_move_draw_point,
    handle_remove_custom_vector,
    handle_select_country,
    handle_toggle_countries_mode,
    handle_toggle_country,
    handle_toggle_draw,
    handle_upload_custom_vector,
    hovered_country,
    is_drawing,
    is_editing_shape,
    selected_countries,
    set_countries_mode,
    set_cursor_lng_lat,
    set_custom_vector_dataset,
    set_custom_vector_visible,
    set_draw_points,
    set_drawn_polygon_feature,
    set_hovered_country,
    set_is_drawing,
    set_is_editing_shape,
    set_selected_countries,
  }
}
