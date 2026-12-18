import { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import type { HistoricalBorderFeature, HistoricalBordersResponse } from '@server/AtlasBordersService'
import { parseDvsbWirePacket, type SubadminBinarySlice } from '@framework/atlas/dvsb_format.ts'
import { onBordersUpdate } from '@framework/config/config_hot_reload'
import { normaliseBorderDatasetId, type ProjectionType, type UnifiedBorderTierConfig } from '@framework/geopng/types.ts'
import { UfDate } from '@framework/utils/uf_date'
import {
  clearClientBordersCache,
  client_borders_cache,
  client_borders_cache_meta,
  client_in_flight_fetches,
  type ClientInFlightEntry,
  computeOverscanBBox,
  deleteClientBordersCacheEntry,
  findCoveringClientBordersEntry,
  type HistoricalBordersCollection,
  isBinaryBorderDataset,
  isSubadminBorderDataset,
  resolveCanonicalSubadminQueryZoom,
  resolveSubadminZoomTag,
  setClientBordersCacheEntry,
  type SubadminLoadedState,
} from './historical_borders_cache.ts'
import { fetchAndDecodeBordersInWorker, scheduleSubadminRefreshPoll } from './use_atlas_borders_worker.ts'

export {
  clearClientBordersCache,
  type HistoricalBordersCollection,
  isBinaryBorderDataset,
  isSubadminBorderDataset,
}

export interface HistoricalBordersHookResult {
  bordersData: {
    binary?: SubadminBinarySlice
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

/**
 * Asynchronously fetches and caches historical borders (zero-JSON DVSB binary for subadmin layers).
 *
 * @param {string} arg0_dataset
 * @param {number} arg1_year
 * @param {number} [arg2_month=1]
 * @param {number} [arg3_day=1]
 * @param {AbortSignal} [arg4_signal]
 * @param {object} [arg5_subadmin_opts]
 *
 * @returns {Promise<HistoricalBordersCollection>}
 */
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
    projection?: ProjectionType
    strokeColor?: string
    zoom?: number
  }
): Promise<HistoricalBordersCollection> {
  //Convert from parameters
  let dataset = normaliseBorderDatasetId(arg0_dataset, 'dejure_borders')
  let day = arg3_day
  let month = arg2_month
  let signal = arg4_signal
  let sub_opts = arg5_subadmin_opts || {}
  let year = arg1_year

  //Declare local instance variables
  let is_bin = isBinaryBorderDataset(dataset)
  let is_sub = isSubadminBorderDataset(dataset)
  let bbox_key = sub_opts.bbox ? sub_opts.bbox.join(',') : ''
  let zoom_tag = resolveSubadminZoomTag(
    dataset,
    sub_opts.zoom,
    sub_opts.minZoomAdm0,
    sub_opts.minZoomAdm1,
    sub_opts.minZoomAdm2,
    sub_opts.minZoomAdm3
  )
  let cache_key = is_bin
    ? `${dataset}:${year}-${month}-${day}:${zoom_tag}:${bbox_key}`
    : `${dataset}:${year}-${month}-${day}`

  //Guard clauses
  if (signal?.aborted)
    throw new DOMException('Aborted', 'AbortError')

  if (client_borders_cache.has(cache_key)) {
    let cached = client_borders_cache.get(cache_key)!
    if ((cached.features && cached.features.length > 0) || cached.binary || year < -3000 || is_bin) {
      client_borders_cache.delete(cache_key)
      client_borders_cache.set(cache_key, cached)
      return cached
    }
    deleteClientBordersCacheEntry(cache_key)
  }

  let flight = client_in_flight_fetches.get(cache_key)
  if (flight && flight.controller.signal.aborted) {
    client_in_flight_fetches.delete(cache_key)
    flight = undefined
  }
  if (!flight) {
    let endpoint = is_bin ? '/api/atlas/borders.bin' : '/api/atlas/borders.json'
    let url = `${endpoint}?year=${year}&dataset=${dataset}&day=${day}&month=${month}`
    if (is_bin) {
      if (sub_opts.zoom !== undefined)
        url += `&zoom=${sub_opts.zoom}`
      if (sub_opts.bbox)
        url += `&bbox=${sub_opts.bbox.join(',')}`
      if (is_sub) {
        if (sub_opts.minZoomAdm0 !== undefined)
          url += `&min_zoom_adm0=${sub_opts.minZoomAdm0}`
        if (sub_opts.minZoomAdm1 !== undefined)
          url += `&min_zoom_adm1=${sub_opts.minZoomAdm1}`
        if (sub_opts.minZoomAdm2 !== undefined)
          url += `&min_zoom_adm2=${sub_opts.minZoomAdm2}`
        if (sub_opts.minZoomAdm3 !== undefined)
          url += `&min_zoom_adm3=${sub_opts.minZoomAdm3}`
      }
    }

    let controller = new AbortController()
    let created_flight: ClientInFlightEntry = {
      controller,
      promise: Promise.resolve(null as unknown as HistoricalBordersCollection),
      subscribers: 0,
    }
    let promise = (async (): Promise<HistoricalBordersCollection> => {
      try {
        let toCollectionFromBinary = (arg0_slice: SubadminBinarySlice): HistoricalBordersCollection => {
          let formatted_date = UfDate.formatDate({ day: arg0_slice.day, month: arg0_slice.month, year: arg0_slice.year })
          let coll = {
            binary: arg0_slice,
            count: arg0_slice.feature_count,
            date: formatted_date,
            features: [] as HistoricalBorderFeature[],
            source: 'naissance' as const,
            tag: cache_key,
            type: 'FeatureCollection' as const,
            year: arg0_slice.year,
          }
          return {
            binary: arg0_slice,
            collection: coll,
            count: arg0_slice.feature_count,
            date: formatted_date,
            domain: arg0_slice.domain,
            features: [],
            source: 'naissance',
            timestamp: arg0_slice.timestamp,
            year: arg0_slice.year,
          }
        }
        let toCollectionFromJson = (arg0_raw: HistoricalBordersResponse): HistoricalBordersCollection => {
          let coll = {
            count: arg0_raw.count,
            date: arg0_raw.date || arg0_raw.features[0]?.properties?.date,
            features: arg0_raw.features,
            source: arg0_raw.source,
            tag: cache_key,
            type: 'FeatureCollection' as const,
            year: arg0_raw.year,
          }
          return {
            ...arg0_raw,
            collection: coll,
          }
        }

        let atlas_cache_status = 'fresh'
        let data: HistoricalBordersCollection | null = null
        let manifest_sig = ''
        if (is_bin) {
          let hex = (sub_opts.strokeColor || '#d4af37').replace('#', '')
          if (hex.length === 3)
            hex = hex.split('').map((arg0_c) => arg0_c + arg0_c).join('')
          let hex_num = parseInt(hex, 16)
          let stroke_rgba: [number, number, number, number] = Number.isNaN(hex_num)
            ? [212, 175, 55, 255]
            : [(hex_num >> 16) & 255, (hex_num >> 8) & 255, hex_num & 255, 255]

          try {
            let worker_res = await fetchAndDecodeBordersInWorker({
              deduplicateStrokes: is_sub,
              projection: sub_opts.projection || 'Mercator',
              signal: controller.signal,
              strokeColorRgba: stroke_rgba,
              url,
            })
            if (worker_res) {
              atlas_cache_status = (worker_res.cache_status || 'fresh').toLowerCase()
              manifest_sig = worker_res.manifest_sig || ''
              data = worker_res.is_json
                ? toCollectionFromJson(worker_res.json_payload)
                : toCollectionFromBinary(worker_res.binary)
            }
          } catch (arg0_worker_err: any) {
            if (arg0_worker_err?.name === 'AbortError' || controller.signal.aborted)
              throw arg0_worker_err
            console.warn('[useHistoricalBorders] Worker fetch/decode failed, falling back to main-thread fetch:', arg0_worker_err)
          }
        }

        if (!data) {
          let res: Response | null = null
          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              res = await fetch(url, { signal: controller.signal })
              if (res.ok || res.status < 500 || attempt === 1)
                break
            } catch (arg0_fetch_err: any) {
              if (arg0_fetch_err?.name === 'AbortError' || controller.signal.aborted || attempt === 1)
                throw arg0_fetch_err
            }

            await new Promise<void>((arg0_resolve, arg1_reject) => {
              if (controller.signal.aborted) {
                arg1_reject(new DOMException('Aborted', 'AbortError'))
                return
              }
              let onWaitAbort = () => {
                clearTimeout(retry_tid)
                arg1_reject(new DOMException('Aborted', 'AbortError'))
              }
              let retry_tid = setTimeout(() => {
                controller.signal.removeEventListener('abort', onWaitAbort)
                arg0_resolve()
              }, 350)
              controller.signal.addEventListener('abort', onWaitAbort, { once: true })
            })
          }

          if (!res || !res.ok)
            throw new Error(`HTTP error ${res ? res.status : 'network'}`)

          let content_type = (res.headers.get('content-type') || '').toLowerCase()
          let atlas_fmt = (res.headers.get('x-atlas-format') || '').toLowerCase()
          atlas_cache_status = (res.headers.get('x-atlas-cache-status') || atlas_cache_status).toLowerCase()
          manifest_sig = res.headers.get('x-atlas-manifest-sig') || manifest_sig

          if (is_bin && (atlas_fmt === 'dvsb-v3' || atlas_fmt === 'dvsb-v2' || atlas_fmt === 'dvsb-v1' || content_type.includes('octet-stream'))) {
            let ab = await res.arrayBuffer()
            data = toCollectionFromBinary(parseDvsbWirePacket(ab))
          } else {
            let raw_data: HistoricalBordersResponse = await res.json()
            data = toCollectionFromJson(raw_data)
          }
        }

        if (is_bin && (atlas_cache_status === 'compiling' || atlas_cache_status === 'stale-revalidating'))
          scheduleSubadminRefreshPoll(manifest_sig)

        let skip_non_fresh_binary = Boolean(is_bin && (atlas_cache_status !== 'fresh' || !data.binary))
        if (!skip_non_fresh_binary) {
          let entry_meta: SubadminLoadedState | undefined = (data.binary && sub_opts.bbox)
            ? {
              dataset,
              loaded_bbox: sub_opts.bbox,
              slice_key: cache_key,
              valid_from_ts: data.binary.valid_from_ts,
              valid_until_ts: data.binary.valid_until_ts,
              zoom_tag,
            }
            : undefined
          setClientBordersCacheEntry(cache_key, data, entry_meta)
        }
        return data
      } finally {
        if (client_in_flight_fetches.get(cache_key) === created_flight)
          client_in_flight_fetches.delete(cache_key)
      }
    })()

    created_flight.promise = promise
    flight = created_flight
    client_in_flight_fetches.set(cache_key, created_flight)
  }

  flight.subscribers++
  let aborted_locally = false
  let onAbort = () => {
    aborted_locally = true
    flight!.subscribers = Math.max(0, flight!.subscribers - 1)
    if (flight!.subscribers === 0) {
      if (client_in_flight_fetches.get(cache_key) === flight)
        client_in_flight_fetches.delete(cache_key)
      flight!.controller.abort()
    }
  }
  if (signal)
    signal.addEventListener('abort', onAbort, { once: true })

  try {
    let result = await flight.promise
    if (aborted_locally || signal?.aborted)
      throw new DOMException('Aborted', 'AbortError')
    return result
  } finally {
    if (signal)
      signal.removeEventListener('abort', onAbort)
  }
}

/**
 * Race-free React hook to asynchronously fetch, cache, and contain-skip historical borders
 * using monotonic request epochs, canonical LOD zoom bucketing, and overscan bbox containment.
 */
export let useHistoricalBorders = function (
  arg0_active_layer_id?: string | null,
  arg1_timeline_year: number = 1950,
  arg2_enabled: boolean = false,
  arg3_dataset?: string,
  arg4_options?: {
    bbox?: [number, number, number, number]
    isMobile?: boolean
    isPlaying?: boolean
    projection?: ProjectionType
    snapToKeyframes?: boolean
    strokeColor?: string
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
  let borders_data: HistoricalBordersHookResult['bordersData']
  let cache_key: string
  let dataset = normaliseBorderDatasetId(
    custom_dataset || (active_layer_id && active_layer_id.includes('border') ? active_layer_id : undefined),
    'dejure_borders'
  )
  let debounce_timer_ref = useRef<NodeJS.Timeout | null>(null)
  let domain: [number, number] | null
  let effective_day: number
  let effective_month: number
  let effective_year: number
  let error: string | null
  let has_loaded_ref = useRef<boolean>(false)
  let in_flight_target_key_ref = useRef<string>('')
  let is_active: boolean
  let is_loading: boolean
  let is_mobile = Boolean(options.isMobile)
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
    projection?: ProjectionType
    stroke_color?: string
    target_ts: number
    viewport_bbox?: [number, number, number, number]
    year: number
    zoom?: number
    zoom_tag: string
  }>({
    cache_key: '',
    dataset,
    day: 1,
    is_playing: false,
    month: 1,
    target_ts: 0,
    year: 1950,
    zoom_tag: '',
  })
  let last_dispatch_ms_ref = useRef<number>(0)
  let loaded_state_ref = useRef<SubadminLoadedState | null>(null)
  let prev_dataset_ref = useRef<string>(dataset)
  let prev_date_key_ref = useRef<string>('')
  let pump_queue: () => void
  let rendered_key_ref = useRef<string>('')
  let request_epoch_ref = useRef<number>(0)
  let set_borders_data: React.Dispatch<React.SetStateAction<HistoricalBordersHookResult['bordersData']>>
  let set_domain: React.Dispatch<React.SetStateAction<[number, number] | null>>
  let set_error: React.Dispatch<React.SetStateAction<string | null>>
  let set_is_loading: React.Dispatch<React.SetStateAction<boolean>>
  let set_source: React.Dispatch<React.SetStateAction<'naissance' | null>>
  let _snap_to_keyframes = Boolean(options.snapToKeyframes)
  let source: 'naissance' | null
  let was_playing_ref = useRef<boolean>(is_playing)

  //Function body
  ;[borders_data, set_borders_data] = useState<HistoricalBordersHookResult['bordersData']>(null)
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

  let is_binary_ds = isBinaryBorderDataset(dataset)
  let is_subadmin = isSubadminBorderDataset(dataset)
  let raw_zoom = options.zoom ?? 2
  let min_z0 = options.unifiedTiers ? (options.unifiedTiers.adm0Visible === false ? 999 : options.unifiedTiers.adm0MinZoom) : undefined
  let min_z1 = options.unifiedTiers ? (options.unifiedTiers.adm1Visible === false ? 999 : options.unifiedTiers.adm1MinZoom) : undefined
  let min_z2 = options.unifiedTiers ? (options.unifiedTiers.adm2Visible === false ? 999 : options.unifiedTiers.adm2MinZoom) : undefined
  let min_z3 = options.unifiedTiers ? (options.unifiedTiers.adm3Visible === false ? 999 : options.unifiedTiers.adm3MinZoom) : undefined
  let zoom_tag = resolveSubadminZoomTag(dataset, raw_zoom, min_z0, min_z1, min_z2, min_z3)
  let quant_zoom = is_binary_ds ? resolveCanonicalSubadminQueryZoom(dataset, raw_zoom, min_z0, min_z1, min_z2, min_z3) : undefined
  let overscan_bbox = is_binary_ds ? computeOverscanBBox(options.bbox, dataset, raw_zoom) : undefined

  let date_fields = useMemo(() => {
    let d_obj = UfDate.fromFractionalYear(timeline_year)
    let e_year = d_obj.year
    let e_month = is_subadmin ? d_obj.month : ((e_year < 1886) ? 1 : d_obj.month)
    let e_day = is_subadmin ? d_obj.day : ((e_year < 1886) ? 1 : d_obj.day)
    let t_ts = UfDate.getTimestamp({ day: e_day, hour: 0, minute: 0, month: e_month, year: e_year })
    return { e_day, e_month, e_year, t_ts }
  }, [is_subadmin, timeline_year])
  effective_year = date_fields.e_year
  effective_month = date_fields.e_month
  effective_day = date_fields.e_day
  let target_ts = date_fields.t_ts

  cache_key = is_binary_ds
    ? `${dataset}:${effective_year}-${effective_month}-${effective_day}:${zoom_tag}:${overscan_bbox ? overscan_bbox.join(',') : ''}`
    : `${dataset}:${effective_year}-${effective_month}-${effective_day}`
  let viewport_bbox_key = options.bbox ? options.bbox.join(',') : ''

  pump_queue = useCallback(function () {
    let target = latest_target_ref.current
    let is_bin = isBinaryBorderDataset(target.dataset)

    if (rendered_key_ref.current === target.cache_key && client_borders_cache.has(target.cache_key))
      return

    //0. Overscan viewport + temporal validity containment skip for all binary border datasets
    if (is_bin && loaded_state_ref.current) {
      let ls = loaded_state_ref.current
      let vp = target.viewport_bbox
      let lb = ls.loaded_bbox
      let bbox_covered = !vp || (
        vp[0] >= lb[0] &&
        vp[1] >= lb[1] &&
        vp[2] <= lb[2] &&
        vp[3] <= lb[3]
      )
      if (
        ls.dataset === target.dataset &&
        ls.zoom_tag === target.zoom_tag &&
        bbox_covered &&
        target.target_ts >= ls.valid_from_ts &&
        target.target_ts < ls.valid_until_ts &&
        client_borders_cache.has(ls.slice_key)
      ) {
        rendered_key_ref.current = ls.slice_key
        return
      }
    }

    //1. Instant client-side exact or covering spatial-temporal cache hit
    let cached_hit: HistoricalBordersCollection | undefined = undefined
    let cached_meta: SubadminLoadedState | undefined = undefined
    let resolved_key = target.cache_key
    if (client_borders_cache.has(target.cache_key)) {
      cached_hit = client_borders_cache.get(target.cache_key)!
      cached_meta = client_borders_cache_meta.get(target.cache_key)
    } else if (is_bin) {
      let covering = findCoveringClientBordersEntry(target.dataset, target.zoom_tag, target.viewport_bbox, target.target_ts)
      if (covering) {
        cached_hit = covering.coll
        cached_meta = covering.meta
        resolved_key = covering.meta.slice_key
      }
    }

    if (cached_hit) {
      if ((cached_hit.features && cached_hit.features.length > 0) || cached_hit.binary || target.year < -3000 || is_bin) {
        let coll = (cached_hit as any).collection || {
          binary: cached_hit.binary,
          count: cached_hit.count,
          date: cached_hit.date || cached_hit.features[0]?.properties?.date,
          features: cached_hit.features,
          tag: resolved_key,
          type: 'FeatureCollection',
          year: cached_hit.year,
        }
        rendered_key_ref.current = resolved_key
        has_loaded_ref.current = true
        if (cached_hit.binary && (cached_meta?.loaded_bbox || target.bbox)) {
          loaded_state_ref.current = cached_meta || {
            dataset: target.dataset,
            loaded_bbox: target.bbox!,
            slice_key: resolved_key,
            valid_from_ts: cached_hit.binary.valid_from_ts,
            valid_until_ts: cached_hit.binary.valid_until_ts,
            zoom_tag: target.zoom_tag,
          }
        }
        set_borders_data(coll)
        set_domain(cached_hit.domain)
        set_source(cached_hit.source)
        set_is_loading(false)
        set_error(null)
        return
      }
      deleteClientBordersCacheEntry(resolved_key)
    }

    //2. Deduplicate or cancel in-flight fetch safely via monotonic epoch
    if (active_fetch_ref.current) {
      if (in_flight_target_key_ref.current === target.cache_key)
        return
      if (!target.is_playing && active_controller_ref.current) {
        request_epoch_ref.current++
        active_controller_ref.current.abort()
        active_controller_ref.current = null
        active_fetch_ref.current = false
        in_flight_target_key_ref.current = ''
      } else {
        return
      }
    }

    //3. Dispatch single in-flight network request guarded by monotonic request epoch
    let my_epoch = ++request_epoch_ref.current
    last_dispatch_ms_ref.current = Date.now()
    active_fetch_ref.current = true
    let controller = new AbortController()
    active_controller_ref.current = controller

    let current_target = target
    let target_key = target.cache_key
    in_flight_target_key_ref.current = target_key
    if (!has_loaded_ref.current)
      set_is_loading(true)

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
        projection: current_target.projection,
        strokeColor: current_target.stroke_color,
        zoom: current_target.zoom,
      }
    )
      .then((arg0_data) => {
        if (request_epoch_ref.current !== my_epoch)
          return

        active_fetch_ref.current = false
        active_controller_ref.current = null
        in_flight_target_key_ref.current = ''

        let coll = (arg0_data as any).collection || {
          binary: arg0_data.binary,
          count: arg0_data.count,
          date: arg0_data.date || arg0_data.features[0]?.properties?.date,
          features: arg0_data.features,
          tag: target_key,
          type: 'FeatureCollection',
          year: arg0_data.year,
        }

        rendered_key_ref.current = target_key
        has_loaded_ref.current = true
        if (arg0_data.binary && current_target.bbox) {
          loaded_state_ref.current = {
            dataset: current_target.dataset,
            loaded_bbox: current_target.bbox,
            slice_key: target_key,
            valid_from_ts: arg0_data.binary.valid_from_ts,
            valid_until_ts: arg0_data.binary.valid_until_ts,
            zoom_tag: current_target.zoom_tag,
          }
        }
        set_borders_data(coll)
        set_domain(arg0_data.domain)
        set_source(arg0_data.source)
        set_is_loading(false)
        set_error(null)

        let next_target = latest_target_ref.current
        if (next_target.cache_key !== target_key)
          pump_queue()
      })
      .catch((arg0_err: any) => {
        //Stale/superseded epoch must NEVER overwrite newer in-flight refs or trigger extra requests
        if (request_epoch_ref.current !== my_epoch)
          return

        active_fetch_ref.current = false
        active_controller_ref.current = null
        in_flight_target_key_ref.current = ''

        if (arg0_err?.name === 'AbortError') {
          if (latest_target_ref.current.cache_key !== target_key || !controller.signal.aborted) {
            setTimeout(() => {
              if (request_epoch_ref.current === my_epoch)
                pump_queue()
            }, 150)
          }
          return
        }

        console.error('[useHistoricalBorders] Failed to load borders:', arg0_err)
        set_error(arg0_err?.message || 'Error loading historical borders')
        set_is_loading(false)
      })
  }, [])

  useEffect(() => {
    if (!is_active) {
      request_epoch_ref.current++
      if (active_controller_ref.current)
        active_controller_ref.current.abort()
      active_controller_ref.current = null
      active_fetch_ref.current = false
      in_flight_target_key_ref.current = ''
      has_loaded_ref.current = false
      loaded_state_ref.current = null
      rendered_key_ref.current = ''
      set_borders_data(null)
      set_is_loading(false)
      set_error(null)
      return
    }

    let dataset_changed = prev_dataset_ref.current !== dataset
    prev_dataset_ref.current = dataset
    if (dataset_changed)
      loaded_state_ref.current = null

    let cur_date_key = `${effective_year}-${effective_month}-${effective_day}`
    let date_changed = prev_date_key_ref.current !== '' && prev_date_key_ref.current !== cur_date_key
    prev_date_key_ref.current = cur_date_key

    let just_stopped = was_playing_ref.current && !is_playing
    was_playing_ref.current = is_playing

    latest_target_ref.current = {
      bbox: overscan_bbox,
      cache_key,
      dataset,
      day: effective_day,
      is_playing,
      minZoomAdm0: min_z0,
      minZoomAdm1: min_z1,
      minZoomAdm2: min_z2,
      minZoomAdm3: min_z3,
      month: effective_month,
      projection: options.projection,
      stroke_color: options.strokeColor,
      target_ts,
      viewport_bbox: options.bbox,
      year: effective_year,
      zoom: quant_zoom,
      zoom_tag,
    }

    //0. Fast containment skip (zero debounce, zero fetch)
    if (!dataset_changed && is_binary_ds && loaded_state_ref.current) {
      let ls = loaded_state_ref.current
      let vp = options.bbox
      let lb = ls.loaded_bbox
      let bbox_covered = !vp || (
        vp[0] >= lb[0] &&
        vp[1] >= lb[1] &&
        vp[2] <= lb[2] &&
        vp[3] <= lb[3]
      )
      if (
        ls.dataset === dataset &&
        ls.zoom_tag === zoom_tag &&
        bbox_covered &&
        target_ts >= ls.valid_from_ts &&
        target_ts < ls.valid_until_ts &&
        client_borders_cache.has(ls.slice_key)
      ) {
        return
      }
    }

    //1. Instant client-side exact or spatial-temporal covering cache hit
    if (
      client_borders_cache.has(cache_key) ||
      (is_binary_ds && findCoveringClientBordersEntry(dataset, zoom_tag, options.bbox, target_ts) !== null)
    ) {
      if (debounce_timer_ref.current)
        clearTimeout(debounce_timer_ref.current)
      pump_queue()
      return
    }

    //2. Execute immediately on idle initial load, playback stop, dataset switch, or discrete idle date jump
    let is_idle_date_jump = Boolean(
      date_changed &&
      !is_playing &&
      !active_fetch_ref.current &&
      (Date.now() - last_dispatch_ms_ref.current) >= 120
    )
    if ((!has_loaded_ref.current && !active_fetch_ref.current) || just_stopped || dataset_changed || is_idle_date_jump) {
      if (debounce_timer_ref.current)
        clearTimeout(debounce_timer_ref.current)
      pump_queue()
      return
    }

    //3. If playing, pump queue immediately (single-flight concurrency prevents flooding)
    if (is_playing) {
      pump_queue()
      return
    }

    //4. Debounce continuous panning/scrubbing (crisp on desktop, calmer on mobile to avoid pinch abort loops)
    if (debounce_timer_ref.current)
      clearTimeout(debounce_timer_ref.current)
    debounce_timer_ref.current = setTimeout(() => {
      pump_queue()
    }, is_mobile ? 100 : 40)

    return () => {
      if (debounce_timer_ref.current)
        clearTimeout(debounce_timer_ref.current)
    }
  }, [cache_key, dataset, is_active, effective_year, effective_month, effective_day, is_mobile, is_playing, viewport_bbox_key, pump_queue])

  useEffect(() => {
    let unsubscribe = onBordersUpdate(() => {
      request_epoch_ref.current++
      if (active_controller_ref.current) {
        try {
          active_controller_ref.current.abort()
        } catch {}
        active_controller_ref.current = null
      }
      active_fetch_ref.current = false
      in_flight_target_key_ref.current = ''
      clearClientBordersCache()
      loaded_state_ref.current = null
      rendered_key_ref.current = ''
      has_loaded_ref.current = false
      if (is_active)
        pump_queue()
    })

    return () => {
      unsubscribe()
    }
  }, [is_active, pump_queue])

  //Return statement
  return useMemo(() => ({
    bordersData: borders_data,
    domain,
    error,
    isLoading: is_loading,
    source,
    year: timeline_year,
  }), [borders_data, domain, error, is_loading, source, timeline_year])
}
