import { useState, useEffect, useRef, useCallback } from 'react'
import type { HistoricalBorderFeature, HistoricalBordersResponse } from '@server/AtlasBordersService'
import { onBordersUpdate } from '@framework/config/config_hot_reload'
import { isSubadminBorderDatasetId, normaliseBorderDatasetId, type UnifiedBorderTierConfig } from '@framework/geopng/types'
import { UfDate, type UfDateObject } from '@framework/utils/uf_date'

export interface HistoricalBordersHookResult {
  bordersData: {
    count?: number
    date?: string
    features: HistoricalBorderFeature[]
    tag?: string
    type: 'FeatureCollection'
    year?: number
    [key: string]: any
  } | null
  domain: [number, number] | null
  error: string | null
  isLoading: boolean
  source: 'naissance' | null
  year: number
}

let client_borders_cache = new Map<string, HistoricalBordersResponse>()

/**
 * Clears the client-side historical borders cache.
 *
 * @returns {void}
 */
export let clearClientBordersCache = function (): void {
  //Function body
  client_borders_cache.clear()
}

/**
 * Asynchronously fetches and caches historical borders for a given temporal key.
 *
 * @param {string} arg0_dataset
 * @param {number} arg1_year
 * @param {number} [arg2_month=1]
 * @param {number} [arg3_day=1]
 * @param {AbortSignal} [arg4_signal]
 *
 * @returns {Promise<HistoricalBordersResponse>}
 */
export let isSubadminBorderDataset = function (arg0_dataset?: string): boolean {
  return isSubadminBorderDatasetId(arg0_dataset)
}

export let fetchHistoricalBordersAsync = async function (
  arg0_dataset: string,
  arg1_year: number,
  arg2_month: number = 1,
  arg3_day: number = 1,
  arg4_signal?: AbortSignal,
  arg5_subadmin_opts?: {
    bbox?: [number, number, number, number]
    minZoomAdm0?: number
    minZoomAdm1?: number
    minZoomAdm2?: number
    minZoomAdm3?: number
    zoom?: number
  }
): Promise<HistoricalBordersResponse> {
  //Convert from parameters
  let dataset = normaliseBorderDatasetId(arg0_dataset, 'dejure_borders')
  let day = arg3_day
  let month = arg2_month
  let signal = arg4_signal
  let sub_opts = arg5_subadmin_opts || {}
  let year = arg1_year

  //Declare local instance variables
  let bbox_key = sub_opts.bbox ? sub_opts.bbox.join(',') : ''
  let zoom_key = sub_opts.zoom !== undefined ? `z${sub_opts.zoom}` : ''
  let tiers_key = `${sub_opts.minZoomAdm0 ?? ''}_${sub_opts.minZoomAdm1 ?? ''}_${sub_opts.minZoomAdm2 ?? ''}_${sub_opts.minZoomAdm3 ?? ''}`
  let cache_key = isSubadminBorderDataset(dataset)
    ? `${dataset}:${year}-${month}-${day}:${zoom_key}:${bbox_key}:${tiers_key}`
    : `${dataset}:${year}-${month}-${day}`
  let data: HistoricalBordersResponse
  let max_cache_size: number
  let oldest_k: string | undefined
  let res: Response
  let url: string

  //Guard clauses
  if (client_borders_cache.has(cache_key)) {
    let cached = client_borders_cache.get(cache_key)!
    if (cached.features && (cached.features.length > 0 || year < -3000 || isSubadminBorderDataset(dataset)))
      return cached
    client_borders_cache.delete(cache_key)
  }

  //Function body
  url = `/api/atlas/borders.json?year=${year}&dataset=${dataset}&day=${day}&month=${month}`
  if (isSubadminBorderDataset(dataset)) {
    if (sub_opts.zoom !== undefined)
      url += `&zoom=${sub_opts.zoom}`
    if (sub_opts.bbox)
      url += `&bbox=${sub_opts.bbox.join(',')}`
    if (sub_opts.minZoomAdm0 !== undefined)
      url += `&min_zoom_adm0=${sub_opts.minZoomAdm0}`
    if (sub_opts.minZoomAdm1 !== undefined)
      url += `&min_zoom_adm1=${sub_opts.minZoomAdm1}`
    if (sub_opts.minZoomAdm2 !== undefined)
      url += `&min_zoom_adm2=${sub_opts.minZoomAdm2}`
    if (sub_opts.minZoomAdm3 !== undefined)
      url += `&min_zoom_adm3=${sub_opts.minZoomAdm3}`
  }
  res = await fetch(url, { signal })
  if (!res.ok)
    throw new Error(`HTTP error ${res.status}`)

  data = await res.json()
  let collection: {
    count?: number
    date?: string
    features: HistoricalBorderFeature[]
    source?: 'naissance' | null
    tag?: string
    type: 'FeatureCollection'
    year?: number
    [key: string]: any
  } = {
    count: data.count,
    date: data.date || data.features[0]?.properties?.date,
    features: data.features,
    source: data.source,
    tag: cache_key,
    type: 'FeatureCollection',
    year: data.year,
  }
  ;(data as any).collection = collection

  //Cap client-side cache
  max_cache_size = 1000
  while (client_borders_cache.size >= max_cache_size) {
    oldest_k = client_borders_cache.keys().next().value
    if (oldest_k) {
      client_borders_cache.delete(oldest_k)
    } else {
      break
    }
  }

  client_borders_cache.set(cache_key, data)

  //Return statement
  return data
}

/**
 * Hook to asynchronously fetch and cache historical borders from atlas_dejure.naissance and atlas_defacto.naissance.
 * Operates a single-in-flight background queue during timelapse playback to prevent network saturation,
 * whilst providing instant responsive updates on playback stop and timeline scrubbing.
 *
 * @param {string | null} [arg0_active_layer_id]
 * @param {number} arg1_timeline_year
 * @param {boolean} [arg2_enabled=false]
 * @param {string} [arg3_dataset]
 * @param {{ isPlaying?: boolean; snapToKeyframes?: boolean } | boolean} [arg4_options]
 *
 * @returns {HistoricalBordersHookResult}
 */
export let useHistoricalBorders = function (
  arg0_active_layer_id?: string | null,
  arg1_timeline_year: number = 1950,
  arg2_enabled: boolean = false,
  arg3_dataset?: string,
  arg4_options?: {
    bbox?: [number, number, number, number]
    isPlaying?: boolean
    snapToKeyframes?: boolean
    unifiedTiers?: UnifiedBorderTierConfig
    zoom?: number
  } | boolean
): HistoricalBordersHookResult {
  //Convert from parameters
  let active_layer_id = arg0_active_layer_id
  let custom_dataset = arg3_dataset
  let enabled = arg2_enabled
  let options = (typeof arg4_options === 'object' && arg4_options !== null) ? arg4_options : { isPlaying: Boolean(arg4_options) }
  let timeline_year = arg1_timeline_year

  //Declare local instance variables
  let active_controller_ref = useRef<AbortController | null>(null)
  let active_fetch_ref = useRef<boolean>(false)
  let borders_data: {
    count?: number
    date?: string
    features: HistoricalBorderFeature[]
    tag?: string
    type: 'FeatureCollection'
    year?: number
    [key: string]: any
  } | null
  let cache_key: string
  let dataset = normaliseBorderDatasetId(
    custom_dataset || (active_layer_id && active_layer_id.includes('border') ? active_layer_id : undefined),
    'dejure_borders'
  )
  let date_obj: UfDateObject
  let debounce_timer_ref = useRef<NodeJS.Timeout | null>(null)
  let domain: [number, number] | null
  let effective_day: number
  let effective_month: number
  let effective_year: number
  let error: string | null
  let in_flight_target_key_ref = useRef<string>('')
  let is_active: boolean
  let is_loading: boolean
  let is_playing = Boolean(options.isPlaying)
  let latest_target_ref = useRef<{
    bbox?: [number, number, number, number]
    cache_key: string
    dataset: string
    day: number
    is_playing: boolean
    minZoomAdm0?: number
    minZoomAdm1?: number
    minZoomAdm2?: number
    minZoomAdm3?: number
    month: number
    year: number
    zoom?: number
  }>({
    cache_key: '',
    dataset,
    day: 1,
    is_playing: false,
    month: 1,
    year: 1950,
  })
  let pump_queue: () => void
  let rendered_key_ref = useRef<string>('')
  let set_borders_data: React.Dispatch<React.SetStateAction<{
    count?: number
    date?: string
    features: HistoricalBorderFeature[]
    tag?: string
    type: 'FeatureCollection'
    year?: number
    [key: string]: any
  } | null>>
  let set_domain: React.Dispatch<React.SetStateAction<[number, number] | null>>
  let set_error: React.Dispatch<React.SetStateAction<string | null>>
  let set_is_loading: React.Dispatch<React.SetStateAction<boolean>>
  let set_source: React.Dispatch<React.SetStateAction<'naissance' | null>>
  let snap_to_keyframes = Boolean(options.snapToKeyframes)
  let source: 'naissance' | null
  let was_playing_ref = useRef<boolean>(is_playing)

  //Function body
  ;[borders_data, set_borders_data] = useState<{
    count?: number
    date?: string
    features: HistoricalBorderFeature[]
    tag?: string
    type: 'FeatureCollection'
    year?: number
    [key: string]: any
  } | null>(null)
  ;[domain, set_domain] = useState<[number, number] | null>(null)
  ;[error, set_error] = useState<string | null>(null)
  ;[is_loading, set_is_loading] = useState<boolean>(false)
  ;[source, set_source] = useState<'naissance' | null>(null)

  is_active =
    enabled ||
    active_layer_id === 'dejure_borders' ||
    active_layer_id === 'defacto_borders' ||
    active_layer_id === 'statistical_borders' ||
    active_layer_id === 'detailed_borders' ||
    active_layer_id === 'simplified_borders' ||
    Boolean(active_layer_id && active_layer_id.includes('border'))

  let is_subadmin = isSubadminBorderDataset(dataset)
  let quant_zoom = (is_subadmin && options.zoom !== undefined) ? (Math.round(options.zoom * 2) / 2) : undefined
  let quant_bbox: [number, number, number, number] | undefined = (is_subadmin && options.bbox)
    ? [
      Math.max(-180, Math.floor(options.bbox[0]) - 1),
      Math.max(-90, Math.floor(options.bbox[1]) - 1),
      Math.min(180, Math.ceil(options.bbox[2]) + 1),
      Math.min(90, Math.ceil(options.bbox[3]) + 1),
    ]
    : undefined
  let min_z0 = options.unifiedTiers ? (options.unifiedTiers.adm0Visible === false ? 999 : options.unifiedTiers.adm0MinZoom) : undefined
  let min_z1 = options.unifiedTiers ? (options.unifiedTiers.adm1Visible === false ? 999 : options.unifiedTiers.adm1MinZoom) : undefined
  let min_z2 = options.unifiedTiers ? (options.unifiedTiers.adm2Visible === false ? 999 : options.unifiedTiers.adm2MinZoom) : undefined
  let min_z3 = options.unifiedTiers ? (options.unifiedTiers.adm3Visible === false ? 999 : options.unifiedTiers.adm3MinZoom) : undefined

  date_obj = UfDate.fromFractionalYear(timeline_year)
  effective_year = date_obj.year
  effective_month = is_subadmin ? date_obj.month : ((effective_year < 1886) ? 1 : date_obj.month)
  effective_day = is_subadmin ? date_obj.day : ((effective_year < 1886) ? 1 : date_obj.day)

  cache_key = is_subadmin
    ? `${dataset}:${effective_year}-${effective_month}-${effective_day}:z${quant_zoom ?? 'none'}:${quant_bbox ? quant_bbox.join(',') : ''}:${min_z0 ?? ''}_${min_z1 ?? ''}_${min_z2 ?? ''}_${min_z3 ?? ''}`
    : `${dataset}:${effective_year}-${effective_month}-${effective_day}`

  pump_queue = useCallback(function () {
    let target = latest_target_ref.current

    //Guard clause: already rendered
    if (rendered_key_ref.current === target.cache_key && client_borders_cache.has(target.cache_key))
      return

    //1. Instant client-side cache hit
    if (client_borders_cache.has(target.cache_key)) {
      let cached = client_borders_cache.get(target.cache_key)!
      if (cached.features && (cached.features.length > 0 || target.year < -3000)) {
        let coll = (cached as any).collection || {
          count: cached.count,
          date: cached.date || cached.features[0]?.properties?.date,
          features: cached.features,
          tag: target.cache_key,
          type: 'FeatureCollection',
          year: cached.year,
        }
        rendered_key_ref.current = target.cache_key
        set_borders_data(coll)
        set_domain(cached.domain)
        set_source(cached.source)
        set_is_loading(false)
        set_error(null)
        return
      }
      client_borders_cache.delete(target.cache_key)
    }

    //2. If a fetch is already in flight
    if (active_fetch_ref.current) {
      if (in_flight_target_key_ref.current === target.cache_key) {
        //Already fetching this exact target: let it proceed without aborting
        return
      }
      if (!target.is_playing && active_controller_ref.current) {
        //User stopped or scrubbed to a different target: abort previous background request
        active_controller_ref.current.abort()
        active_controller_ref.current = null
        active_fetch_ref.current = false
        in_flight_target_key_ref.current = ''
      } else {
        //Playback is actively running: let in-flight request complete smoothly; it will trigger the next target on finish
        return
      }
    }

    //3. Dispatch single in-flight network request
    active_fetch_ref.current = true
    let controller = new AbortController()
    active_controller_ref.current = controller

    let current_target = target
    let target_key = target.cache_key
    in_flight_target_key_ref.current = target_key

    fetchHistoricalBordersAsync(
      current_target.dataset,
      current_target.year,
      current_target.month,
      current_target.day,
      controller.signal,
      {
        bbox: current_target.bbox,
        minZoomAdm0: current_target.minZoomAdm0,
        minZoomAdm1: current_target.minZoomAdm1,
        minZoomAdm2: current_target.minZoomAdm2,
        minZoomAdm3: current_target.minZoomAdm3,
        zoom: current_target.zoom,
      }
    )
      .then((arg0_data) => {
        active_fetch_ref.current = false
        active_controller_ref.current = null
        in_flight_target_key_ref.current = ''

        let coll = (arg0_data as any).collection || {
          count: arg0_data.count,
          date: arg0_data.date || arg0_data.features[0]?.properties?.date,
          features: arg0_data.features,
          tag: target_key,
          type: 'FeatureCollection',
          year: arg0_data.year,
        }

        rendered_key_ref.current = target_key
        set_borders_data(coll)
        set_domain(arg0_data.domain)
        set_source(arg0_data.source)
        set_is_loading(false)
        set_error(null)

        //Pump next target if playhead has advanced during network transit
        let next_target = latest_target_ref.current
        if (next_target.cache_key !== target_key)
          pump_queue()
      })
      .catch((arg0_err: any) => {
        active_fetch_ref.current = false
        active_controller_ref.current = null
        in_flight_target_key_ref.current = ''

        if (arg0_err?.name === 'AbortError') {
          //Aborted intentionally to prioritize stopped or scrubbed target
          pump_queue()
          return
        }

        console.error('[useHistoricalBorders] Failed to load borders:', arg0_err)
        set_error(arg0_err?.message || 'Error loading historical borders')
        set_is_loading(false)
      })
  }, [])

  useEffect(() => {
    //Guard clauses
    if (!is_active) {
      if (active_controller_ref.current)
        active_controller_ref.current.abort()
      active_fetch_ref.current = false
      set_borders_data(null)
      set_is_loading(false)
      set_error(null)
      return
    }

    let just_stopped = was_playing_ref.current && !is_playing
    was_playing_ref.current = is_playing

    latest_target_ref.current = {
      bbox: quant_bbox,
      cache_key,
      dataset,
      day: effective_day,
      is_playing,
      minZoomAdm0: min_z0,
      minZoomAdm1: min_z1,
      minZoomAdm2: min_z2,
      minZoomAdm3: min_z3,
      month: effective_month,
      year: effective_year,
      zoom: quant_zoom,
    }

    //1. Instant client-side cache hit
    if (client_borders_cache.has(cache_key)) {
      pump_queue()
      return
    }

    //2. If initial load (borders not yet loaded) or playback just stopped, execute immediately without debounce delay
    if (!borders_data || just_stopped) {
      if (debounce_timer_ref.current)
        clearTimeout(debounce_timer_ref.current)
      pump_queue()
      return
    }

    //3. If playing, pump queue immediately (single-flight concurrency ensures no flooding)
    if (is_playing) {
      pump_queue()
      return
    }

    //4. If paused and scrubbing/panning subadmin, debounce (150ms for subadmin, 40ms sovereign)
    if (debounce_timer_ref.current)
      clearTimeout(debounce_timer_ref.current)
    debounce_timer_ref.current = setTimeout(() => {
      pump_queue()
    }, is_subadmin ? 150 : 40)

    return () => {
      if (debounce_timer_ref.current)
        clearTimeout(debounce_timer_ref.current)
    }
  }, [cache_key, dataset, is_active, effective_year, effective_month, effective_day, is_playing, pump_queue])

  useEffect(() => {
    //Listen to Atlas borders hot updates
    let unsubscribe = onBordersUpdate(() => {
      clearClientBordersCache()
      rendered_key_ref.current = ''
      if (is_active)
        pump_queue()
    })

    return () => {
      unsubscribe()
    }
  }, [is_active, pump_queue])

  //Return statement
  return {
    bordersData: borders_data,
    domain,
    error,
    isLoading: is_loading,
    source,
    year: timeline_year,
  }
}
