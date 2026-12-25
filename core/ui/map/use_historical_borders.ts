import { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback } from 'react'
import type { HistoricalBorderFeature, HistoricalBordersResponse } from '@server/AtlasBordersService'
import { parseDvsbWirePacket, type SubadminBinarySlice } from '@framework/atlas/dvsb_format.ts'
import { onBordersUpdate } from '@framework/config/config_hot_reload'
import { normaliseBorderDatasetId, type ProjectionType, type UnifiedBorderTierConfig } from '@framework/geopng/types.ts'
import { resolveStadesterPlaybackWindow, snapYearToAlignedWindow } from '@framework/stadester/stadester_timeline_registry.ts'
import { UfDate } from '@framework/utils/uf_date'
import {
  buildAtlasSingleBorderUrl, buildAtlasTimelineUrl, clearClientBordersCache, client_borders_cache,
  client_borders_cache_meta, client_in_flight_fetches, type ClientInFlightEntry, computeOverscanBBox,
  deleteClientBordersCacheEntry, findBestMonotonicCachedBorder, findCoveringClientBordersEntry,
  type HistoricalBordersCollection, isAtlasTimelineWindowCached, isBinaryBorderDataset,
  isLoadedBorderStateCovering, isSubadminBorderDataset, parseStrokeHexRgba,
  resolveCanonicalSubadminQueryZoom, resolveSubadminZoomTag, setClientBordersCacheEntry,
  type SubadminLoadedState, wrapBinarySliceAsBordersCollection,
} from './historical_borders_cache.ts'
import { clearStandbyGpuTimelinePools, setStandbyGpuTimelinePool } from './historical_borders_gpu_pool.ts'
import {
  fetchAndDecodeBordersInWorker, fetchAndDecodeTimelineInWorker, scheduleSubadminRefreshPoll, updateBordersTimelinePriorityYear,
} from './use_atlas_borders_worker.ts'

export { clearClientBordersCache, type HistoricalBordersCollection, isBinaryBorderDataset, isSubadminBorderDataset }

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
    isPlaying?: boolean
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
    let url = buildAtlasSingleBorderUrl({
      bbox: sub_opts.bbox, dataset, day, is_bin, is_sub,
      minZoomAdm0: sub_opts.minZoomAdm0, minZoomAdm1: sub_opts.minZoomAdm1,
      minZoomAdm2: sub_opts.minZoomAdm2, minZoomAdm3: sub_opts.minZoomAdm3,
      month, year, zoom: sub_opts.zoom,
    })

    let controller = new AbortController()
    let created_flight: ClientInFlightEntry = {
      controller,
      promise: Promise.resolve(null as unknown as HistoricalBordersCollection),
      subscribers: 0,
    }
    let promise = (async (): Promise<HistoricalBordersCollection> => {
      try {
        let toCollectionFromBinary = (arg0_slice: SubadminBinarySlice): HistoricalBordersCollection =>
          wrapBinarySliceAsBordersCollection(arg0_slice, cache_key)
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
          let stroke_rgba = parseStrokeHexRgba(sub_opts.strokeColor)

          try {
            let worker_res = await fetchAndDecodeBordersInWorker({
              deduplicateStrokes: is_sub,
              projection: sub_opts.projection || 'Mercator',
              signal: controller.signal,
              skipSpatialIndex: Boolean(sub_opts.isPlaying),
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
    isOgCapture?: boolean
    isPlaying?: boolean
    playbackSpeed?: number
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
  let is_og_capture = Boolean(options.isOgCapture)
  let is_playing = Boolean(options.isPlaying)
  let playback_speed = options.playbackSpeed ?? 1
  let active_timeline_window_ref = useRef<{ dataset: string; end: number; key: string; overscan_bbox_key: string; received_first_batch: boolean; start: number; started_ms: number; zoom_tag: string } | null>(null)
  let completed_timeline_keys_ref = useRef<Set<string>>(new Set())
  let failed_timeline_keys_ref = useRef<Set<string>>(new Set())
  let last_displayed_borders_ref = useRef<{ data: any; dataset: string; domain: any; overscan_bbox_key: string; source: any; ts: number; year: number; zoom_tag: string } | null>(null)
  let retry_timer_ref = useRef<NodeJS.Timeout | null>(null)
  let timeline_ctrl_ref = useRef<AbortController | null>(null)
  let timeline_epoch_ref = useRef<number>(0)
  let timeline_in_flight_ref = useRef<Set<string>>(new Set())
  let latest_target_ref = useRef<{
    bbox?: [number, number, number, number]
    cache_key: string
    dataset: string
    day: number
    is_annual_playback: boolean
    is_playing: boolean
    minZoomAdm0?: number
    minZoomAdm1?: number
    minZoomAdm2?: number
    minZoomAdm3?: number
    month: number
    overscan_bbox_key: string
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
    is_annual_playback: false,
    is_playing: false,
    month: 1,
    overscan_bbox_key: '',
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
  let schedule_tl_prefetch_ref = useRef<() => void>(() => {})
  let tl_playback_state_ref = useRef<{ active: boolean; year: number }>({ active: false, year: 1950 })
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
  let overscan_bbox_key = overscan_bbox ? overscan_bbox.join(',') : ''
  let overscan_bbox_ref = useRef<[number, number, number, number] | undefined>(overscan_bbox)
  overscan_bbox_ref.current = overscan_bbox
  //Use compact 20-year DVTL1 buckets on zoomed Subadmin or dense ADM2/ADM3 so packs stay within client LRU limits
  let use_short_tl_window = Boolean(is_subadmin && (dataset === 'adm2_borders' || dataset === 'adm3_borders' || (overscan_bbox_key !== '' && overscan_bbox_key !== '-180,-90,180,90')))

  let is_annual_playback = Boolean(is_playing && playback_speed > 0.1)
  let date_fields = useMemo(() => {
    let d_obj = UfDate.fromFractionalYear(timeline_year)
    let raw_year = d_obj.year
    let e_year = raw_year
    if (is_annual_playback && is_binary_ds) {
      let win = resolveStadesterPlaybackWindow(raw_year, is_mobile, use_short_tl_window)
      if (win.step > 1)
        e_year = snapYearToAlignedWindow(raw_year, win)
    }
    let e_month = is_annual_playback ? 1 : (is_subadmin ? d_obj.month : ((e_year < 1886) ? 1 : d_obj.month))
    let e_day = is_annual_playback ? 1 : (is_subadmin ? d_obj.day : ((e_year < 1886) ? 1 : d_obj.day))
    let t_ts = UfDate.getTimestamp({ day: e_day, hour: 0, minute: 0, month: e_month, year: e_year })
    return { e_day, e_month, e_year, t_ts }
  }, [is_annual_playback, is_binary_ds, is_mobile, is_subadmin, timeline_year, use_short_tl_window])
  effective_year = date_fields.e_year
  effective_month = date_fields.e_month
  effective_day = date_fields.e_day
  let target_ts = date_fields.t_ts
  tl_playback_state_ref.current.active = Boolean(is_active && is_binary_ds && is_annual_playback)
  tl_playback_state_ref.current.year = effective_year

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
    if (is_bin && isLoadedBorderStateCovering(loaded_state_ref.current, target.dataset, target.zoom_tag, target.viewport_bbox, target.target_ts)) {
      rendered_key_ref.current = loaded_state_ref.current!.slice_key
      return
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
        //During playback, resolved_borders_data already returned the cached slice synchronously during render; skip redundant setState churn
        if (!target.is_playing || !cached_hit.binary) {
          set_borders_data(coll)
          set_domain(cached_hit.domain)
          set_source(cached_hit.source)
          set_is_loading(false)
          set_error(null)
        }
        return
      }
      deleteClientBordersCacheEntry(resolved_key)
    }

    //1b. Skip redundant single-frame borders.bin whenever an in-flight DVTL1 pack already covers this annual playback window
    //    (prevents parallel single-frame vs DVTL1 races that clobber GPU pools and cause -tl / non-tl layer swap flicker)
    let active_tl = active_timeline_window_ref.current
    let active_tl_age = active_tl ? (Date.now() - active_tl.started_ms) : 0
    if (
      is_bin &&
      has_loaded_ref.current &&
      target.is_playing &&
      target.is_annual_playback &&
      active_tl &&
      (active_tl.received_first_batch || active_tl_age < 12000) &&
      active_tl.dataset === target.dataset &&
      active_tl.zoom_tag === target.zoom_tag &&
      active_tl.overscan_bbox_key === target.overscan_bbox_key &&
      target.year >= active_tl.start &&
      target.year <= active_tl.end
    ) {
      return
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
        isPlaying: current_target.is_playing,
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

        //If a GPU-pool DVTL1 slice arrived at target_key while this single-frame fetch was in flight, prefer the pool slice to avoid layer-ID swaps
        let preferred_data = arg0_data
        let existing_cached = client_borders_cache.get(target_key)
        if (existing_cached?.binary?.gpu_timeline_pool && !arg0_data.binary?.gpu_timeline_pool)
          preferred_data = existing_cached

        let coll = (preferred_data as any).collection || {
          binary: preferred_data.binary,
          count: preferred_data.count,
          date: preferred_data.date || preferred_data.features[0]?.properties?.date,
          features: preferred_data.features,
          tag: target_key,
          timestamp: preferred_data.binary?.timestamp ?? current_target.target_ts,
          type: 'FeatureCollection',
          year: preferred_data.year,
        }

        let resolved_ts = preferred_data.binary?.timestamp ?? current_target.target_ts
        let prev_disp_now = last_displayed_borders_ref.current
        let is_stale_playback_frame = Boolean(
          current_target.is_playing &&
          prev_disp_now &&
          prev_disp_now.dataset === current_target.dataset &&
          resolved_ts < prev_disp_now.ts &&
          latest_target_ref.current.target_ts >= prev_disp_now.ts
        )
        if (!is_stale_playback_frame) {
          rendered_key_ref.current = target_key
          has_loaded_ref.current = true
          if (preferred_data.binary && current_target.bbox) {
            loaded_state_ref.current = {
              dataset: current_target.dataset, loaded_bbox: current_target.bbox, slice_key: target_key,
              valid_from_ts: preferred_data.binary.valid_from_ts, valid_until_ts: preferred_data.binary.valid_until_ts,
              zoom_tag: current_target.zoom_tag,
            }
          }
          set_borders_data(coll)
          set_domain(preferred_data.domain)
          set_source(preferred_data.source)
          set_is_loading(false)
          set_error(null)
        }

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
            if (retry_timer_ref.current)
              clearTimeout(retry_timer_ref.current)
            retry_timer_ref.current = setTimeout(() => {
              retry_timer_ref.current = null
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
      if (retry_timer_ref.current) {
        clearTimeout(retry_timer_ref.current)
        retry_timer_ref.current = null
      }
      if (active_controller_ref.current)
        active_controller_ref.current.abort()
      active_controller_ref.current = null
      active_fetch_ref.current = false
      in_flight_target_key_ref.current = ''
      has_loaded_ref.current = false
      last_displayed_borders_ref.current = null
      loaded_state_ref.current = null
      rendered_key_ref.current = ''
      set_borders_data(null)
      set_is_loading(false)
      set_error(null)
      return
    }

    let dataset_changed = prev_dataset_ref.current !== dataset
    prev_dataset_ref.current = dataset
    if (dataset_changed) {
      last_displayed_borders_ref.current = null
      loaded_state_ref.current = null
    }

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
      is_annual_playback,
      is_playing,
      minZoomAdm0: min_z0,
      minZoomAdm1: min_z1,
      minZoomAdm2: min_z2,
      minZoomAdm3: min_z3,
      month: effective_month,
      overscan_bbox_key,
      projection: options.projection,
      stroke_color: options.strokeColor,
      target_ts,
      viewport_bbox: options.bbox,
      year: effective_year,
      zoom: quant_zoom,
      zoom_tag,
    }

    //0. Fast containment skip (zero debounce, zero fetch)
    if (!dataset_changed && is_binary_ds && isLoadedBorderStateCovering(loaded_state_ref.current, dataset, zoom_tag, options.bbox, target_ts))
      return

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

  //Proactively stream deduplicated DVTL1 timeline windows (1 HTTP request for up to 80 years, 20 years when zoomed)
  let request_timeline_window = useCallback((arg0_start: number, arg1_end: number, arg2_step: number = 1, arg3_is_prefetch: boolean = false): 'busy' | 'covered' | 'dispatched' => {
    let s_y = Math.max(-10000, Math.min(2026, arg0_start))
    let e_y = Math.max(s_y, Math.min(2026, arg1_end))
    let step = Math.max(1, Math.min(200, Math.round(arg2_step)))
    let tl_key = `${dataset}:${s_y}-${e_y}:s${step}:${zoom_tag}:${overscan_bbox_key}:${options.projection || 'Mercator'}`
    if (failed_timeline_keys_ref.current.has(tl_key))
      return 'busy'
    if (isAtlasTimelineWindowCached({
      completed_keys: completed_timeline_keys_ref.current, current_year: tl_playback_state_ref.current.year,
      dataset, end_y: e_y, overscan_bbox_key, start_y: s_y, step, tl_key, zoom_tag,
    })) {
      return 'covered'
    }
    if (timeline_in_flight_ref.current.has(tl_key))
      return 'busy'
    if (arg3_is_prefetch && timeline_in_flight_ref.current.size > 0)
      return 'busy'

    //Cancel any superseded DVTL1 timeline pack so stale windows/viewports never pile up behind the playhead
    if (timeline_ctrl_ref.current) {
      try { timeline_ctrl_ref.current.abort() } catch {}
      timeline_ctrl_ref.current = null
    }
    timeline_in_flight_ref.current.clear()
    timeline_in_flight_ref.current.add(tl_key)
    let my_tl_epoch = ++timeline_epoch_ref.current

    let cur_overscan = overscan_bbox_ref.current
    let url = buildAtlasTimelineUrl({
      dataset, end_y: e_y, is_subadmin, min_z0, min_z1, min_z2, min_z3,
      overscan_bbox_key: cur_overscan ? overscan_bbox_key : '', quant_zoom, start_y: s_y, step,
    })

    let stroke_rgba = parseStrokeHexRgba(options.strokeColor)
    let ctrl = new AbortController()
    timeline_ctrl_ref.current = ctrl
    let win_bbox: [number, number, number, number] = cur_overscan ? [...cur_overscan] as [number, number, number, number] : [-180, -90, 180, 90]
    if (!arg3_is_prefetch || !active_timeline_window_ref.current)
      active_timeline_window_ref.current = { dataset, end: e_y, key: tl_key, overscan_bbox_key, received_first_batch: false, start: s_y, started_ms: Date.now(), zoom_tag }

    void fetchAndDecodeTimelineInWorker({
      onBatch: (arg0_slices) => {
        if (timeline_epoch_ref.current !== my_tl_epoch)
          return
        if (active_timeline_window_ref.current?.key === tl_key)
          active_timeline_window_ref.current.received_first_batch = true
        if (!arg3_is_prefetch && arg0_slices.length > 0 && arg0_slices[0].gpu_timeline_pool)
          setStandbyGpuTimelinePool(`${dataset}:${zoom_tag}:${overscan_bbox_key}`, arg0_slices[0].gpu_timeline_pool)
        let matched_target = false
        let target_now = latest_target_ref.current
        let target_key_now = target_now.cache_key
        let freshest_slice_entry: HistoricalBordersCollection | null = null
        let freshest_slice_ts = -Infinity
        let prev_shown_ts = (last_displayed_borders_ref.current?.dataset === dataset) ? last_displayed_borders_ref.current.ts : -Infinity
        for (let i = 0; i < arg0_slices.length; i++) {
          let sl = arg0_slices[i]
          let f_key = `${dataset}:${sl.year}-${sl.month}-${sl.day}:${zoom_tag}:${overscan_bbox_key}`
          let entry = wrapBinarySliceAsBordersCollection(sl, f_key)
          setClientBordersCacheEntry(f_key, entry, {
            dataset, loaded_bbox: win_bbox, slice_key: f_key,
            valid_from_ts: sl.valid_from_ts, valid_until_ts: sl.valid_until_ts, zoom_tag,
          })
          if (f_key === target_key_now)
            matched_target = true
          let sl_ts = sl.timestamp
          if (sl_ts <= target_now.target_ts && sl_ts >= prev_shown_ts && sl_ts > freshest_slice_ts) {
            freshest_slice_ts = sl_ts
            freshest_slice_entry = entry
          }
        }
        if (matched_target || freshest_slice_entry !== null) {
          let cur_entry = (matched_target ? client_borders_cache.get(target_key_now) : null) || freshest_slice_entry
          if (cur_entry && (cur_entry as any).collection) {
            let cur_ts = (cur_entry as any).collection.binary?.timestamp ?? (cur_entry as any).collection.timestamp ?? -Infinity
            let allow_batch_commit = (
              !target_now.is_playing ||
              target_now.target_ts < prev_shown_ts ||
              cur_ts > prev_shown_ts ||
              (cur_ts === prev_shown_ts && Boolean(cur_entry.binary?.gpu_timeline_pool) && !last_displayed_borders_ref.current?.data?.binary?.gpu_timeline_pool)
            )
            if (allow_batch_commit) {
              //Abort any racing single-frame borders.bin fetch now that the DVTL1 pool slice covers the playhead
              if (active_fetch_ref.current && active_controller_ref.current && target_now.is_annual_playback) {
                request_epoch_ref.current++
                try { active_controller_ref.current.abort() } catch {}
                active_controller_ref.current = null
                active_fetch_ref.current = false
                in_flight_target_key_ref.current = ''
              }
              rendered_key_ref.current = (cur_entry as any).collection.tag || target_key_now
              has_loaded_ref.current = true
              set_borders_data((cur_entry as any).collection)
            }
          }
        }
      },
      priorityYear: tl_playback_state_ref.current.year,
      projection: options.projection || 'Mercator',
      signal: ctrl.signal,
      strokeColorRgba: stroke_rgba,
      url,
    })
      .then(() => {
        if (timeline_epoch_ref.current === my_tl_epoch)
          completed_timeline_keys_ref.current.add(tl_key)
      })
      .catch((arg0_err: any) => {
        if (arg0_err?.name !== 'AbortError' && !ctrl.signal.aborted) {
          failed_timeline_keys_ref.current.add(tl_key)
          if (active_timeline_window_ref.current?.key === tl_key)
            active_timeline_window_ref.current = null
          if (timeline_epoch_ref.current === my_tl_epoch && latest_target_ref.current.is_playing)
            pump_queue()
        }
      })
      .finally(() => {
        timeline_in_flight_ref.current.delete(tl_key)
        if (active_timeline_window_ref.current?.key === tl_key)
          active_timeline_window_ref.current = null
        if (timeline_epoch_ref.current === my_tl_epoch && tl_playback_state_ref.current.active)
          schedule_tl_prefetch_ref.current()
      })
    return 'dispatched'
  }, [
    dataset, is_subadmin, min_z0, min_z1, min_z2, min_z3,
    options.projection, options.strokeColor, overscan_bbox_key, quant_zoom, zoom_tag,
  ])

  schedule_tl_prefetch_ref.current = () => {
    if (!tl_playback_state_ref.current.active || timeline_in_flight_ref.current.size > 0)
      return
    let cur_yr = tl_playback_state_ref.current.year
    let base_win = resolveStadesterPlaybackWindow(cur_yr, is_mobile, use_short_tl_window)
    if (base_win.endYear >= 2026)
      return
    if (is_mobile || use_short_tl_window) {
      let win_span = Math.max(1, base_win.endYear - base_win.startYear)
      if ((base_win.endYear - cur_yr) > Math.max(20, win_span*0.65))
        return
      let next_win = resolveStadesterPlaybackWindow(base_win.endYear + 1, is_mobile, use_short_tl_window)
      request_timeline_window(next_win.startYear, next_win.endYear, next_win.step, true)
      return
    }
    //Desktop global: pipeline up to 2 windows ahead (<= 240 frames << 440 LRU cap) so prefetching never evicts the active window
    let cursor_end = base_win.endYear
    for (let ahead = 0; ahead < 2 && cursor_end < 2026 && timeline_in_flight_ref.current.size === 0; ahead++) {
      let next_win = resolveStadesterPlaybackWindow(cursor_end + 1, false, false)
      let status = request_timeline_window(next_win.startYear, next_win.endYear, next_win.step, true)
      if (status !== 'covered')
        break
      cursor_end = next_win.endYear
    }
  }

  useLayoutEffect(() => {
    if (!is_active || !is_binary_ds || !is_annual_playback)
      return
    if (timeline_in_flight_ref.current.size > 0)
      updateBordersTimelinePriorityYear(effective_year)
    let win = resolveStadesterPlaybackWindow(effective_year, is_mobile, use_short_tl_window)
    let cur_status = request_timeline_window(win.startYear, win.endYear, win.step, false)
    if (cur_status === 'covered' && timeline_in_flight_ref.current.size === 0)
      schedule_tl_prefetch_ref.current()
  }, [effective_year, is_active, is_annual_playback, is_binary_ds, is_mobile, request_timeline_window, use_short_tl_window])

  //Idle background prewarm for desktop binary timeline window (ADM0 and Subadmin, global AND zoomed-in) after initial paint settles
  let has_borders_loaded = Boolean(borders_data)
  useEffect(() => {
    if (is_og_capture || is_playing || is_mobile || !is_active || !is_binary_ds || !has_borders_loaded)
      return
    let win = resolveStadesterPlaybackWindow(effective_year, false, use_short_tl_window)
    let idle_id: number | null = null
    let timer_id = setTimeout(() => {
      let run_prewarm = () => {
        idle_id = null
        request_timeline_window(win.startYear, win.endYear, win.step, false)
      }
      if (typeof window !== 'undefined' && typeof (window as any).requestIdleCallback === 'function')
        idle_id = (window as any).requestIdleCallback(run_prewarm, { timeout: 1500 })
      else
        run_prewarm()
    }, 2400)
    return () => {
      clearTimeout(timer_id)
      if (idle_id !== null && typeof window !== 'undefined' && typeof (window as any).cancelIdleCallback === 'function')
        (window as any).cancelIdleCallback(idle_id)
    }
  }, [effective_year, has_borders_loaded, is_active, is_binary_ds, is_mobile, is_og_capture, is_playing, request_timeline_window, use_short_tl_window])

  useEffect(() => {
    let unsubscribe = onBordersUpdate(() => {
      request_epoch_ref.current++
      timeline_epoch_ref.current++
      if (retry_timer_ref.current) {
        clearTimeout(retry_timer_ref.current)
        retry_timer_ref.current = null
      }
      if (active_controller_ref.current) {
        try {
          active_controller_ref.current.abort()
        } catch {}
        active_controller_ref.current = null
      }
      if (timeline_ctrl_ref.current) {
        try {
          timeline_ctrl_ref.current.abort()
        } catch {}
        timeline_ctrl_ref.current = null
      }
      active_timeline_window_ref.current = null
      completed_timeline_keys_ref.current.clear()
      failed_timeline_keys_ref.current.clear()
      timeline_in_flight_ref.current.clear()
      active_fetch_ref.current = false
      in_flight_target_key_ref.current = ''
      clearClientBordersCache()
      clearStandbyGpuTimelinePools()
      last_displayed_borders_ref.current = null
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

  //Abort any active border fetches/streams and timers cleanly on unmount
  useEffect(() => {
    return () => {
      request_epoch_ref.current++
      timeline_epoch_ref.current++
      if (debounce_timer_ref.current) {
        clearTimeout(debounce_timer_ref.current)
        debounce_timer_ref.current = null
      }
      if (retry_timer_ref.current) {
        clearTimeout(retry_timer_ref.current)
        retry_timer_ref.current = null
      }
      if (active_controller_ref.current) {
        try { active_controller_ref.current.abort() } catch {}
        active_controller_ref.current = null
      }
      if (timeline_ctrl_ref.current) {
        try { timeline_ctrl_ref.current.abort() } catch {}
        timeline_ctrl_ref.current = null
      }
      active_timeline_window_ref.current = null
      timeline_in_flight_ref.current.clear()
      active_fetch_ref.current = false
      in_flight_target_key_ref.current = ''
    }
  }, [])

  //Zero-stall synchronous render-pass cache lookup with strict GMT+0 timestamp monotonic frame-hold so buffering NEVER snaps back or flickers
  let resolved_borders_data = borders_data
  let resolved_domain = domain
  let resolved_source = source
  let prev_disp = (last_displayed_borders_ref.current && last_displayed_borders_ref.current.dataset === dataset)
    ? last_displayed_borders_ref.current
    : null
  let resolveBordersTimestamp = (arg0_data: any, arg1_fallback_ts: number): number => {
    if (!arg0_data)
      return arg1_fallback_ts
    if (Number.isFinite(arg0_data.binary?.timestamp))
      return arg0_data.binary.timestamp
    if (Number.isFinite(arg0_data.timestamp))
      return arg0_data.timestamp
    if (Number.isFinite(arg0_data.year))
      return UfDate.getTimestamp({ day: 1, hour: 0, minute: 0, month: 1, year: arg0_data.year })
    return arg1_fallback_ts
  }
  if (is_active && is_binary_ds) {
    let is_forward_play = Boolean(is_playing && prev_disp && target_ts >= prev_disp.ts)
    let prev_matches_view = Boolean(prev_disp && prev_disp.zoom_tag === zoom_tag && prev_disp.overscan_bbox_key === overscan_bbox_key)
    let sync_hit: HistoricalBordersCollection | null | undefined = (borders_data?.tag === cache_key)
      ? undefined
      : client_borders_cache.get(cache_key)
    if (!sync_hit && borders_data?.tag !== cache_key) {
      let covering = findCoveringClientBordersEntry(dataset, zoom_tag, options.bbox, target_ts)
      if (covering) {
        let cov_ts = covering.coll.binary?.timestamp ?? -Infinity
        let cov_has_pool = Boolean(covering.coll.binary?.gpu_timeline_pool)
        let prev_has_pool = Boolean(prev_disp?.data?.binary?.gpu_timeline_pool)
        let allow_cov = (
          !is_forward_play ||
          !prev_disp ||
          cov_ts > prev_disp.ts ||
          (cov_ts === prev_disp.ts && (!prev_matches_view || (cov_has_pool && !prev_has_pool)))
        )
        if (allow_cov)
          sync_hit = covering.coll
      }
    }
    if (!sync_hit && is_playing && borders_data?.tag !== cache_key) {
      let min_ts = is_forward_play ? prev_disp!.ts : -Infinity
      let mono_hit = findBestMonotonicCachedBorder(dataset, zoom_tag, overscan_bbox_key, target_ts, min_ts)
      if (mono_hit && mono_hit.binary) {
        let mono_ts = mono_hit.binary.timestamp
        let mono_has_pool = Boolean(mono_hit.binary.gpu_timeline_pool)
        let prev_has_pool = Boolean(prev_disp?.data?.binary?.gpu_timeline_pool)
        let allow_mono = (
          !is_forward_play ||
          !prev_disp ||
          mono_ts > prev_disp.ts ||
          (mono_ts === prev_disp.ts && (!prev_matches_view || (mono_has_pool && !prev_has_pool)))
        )
        if (allow_mono)
          sync_hit = mono_hit
      }
    }
    if (sync_hit && sync_hit.binary) {
      resolved_borders_data = (sync_hit as any).collection || borders_data
      if (sync_hit.domain)
        resolved_domain = sync_hit.domain
      if (sync_hit.source)
        resolved_source = sync_hit.source
    } else if (prev_disp && prev_disp.data && borders_data?.tag !== cache_key) {
      //Preserve the present rendered keyframe instead of snapping back to stale `borders_data` React state while buffering or pausing
      resolved_borders_data = prev_disp.data
      resolved_domain = prev_disp.domain ?? resolved_domain
      resolved_source = prev_disp.source ?? resolved_source
    }
    //Final forward-playback monotonic guard: never allow React state `borders_data` to regress behind `prev_disp.ts`
    if (is_forward_play && prev_disp && prev_disp.data && resolved_borders_data && resolved_borders_data !== prev_disp.data) {
      let cand_ts = resolveBordersTimestamp(resolved_borders_data, target_ts)
      if (cand_ts < prev_disp.ts) {
        resolved_borders_data = prev_disp.data
        resolved_domain = prev_disp.domain ?? resolved_domain
        resolved_source = prev_disp.source ?? resolved_source
      }
    }
    if (resolved_borders_data) {
      let r_yr = resolved_borders_data.binary?.year ?? resolved_borders_data.year ?? effective_year
      let r_ts = resolveBordersTimestamp(resolved_borders_data, target_ts)
      last_displayed_borders_ref.current = {
        data: resolved_borders_data,
        dataset,
        domain: resolved_domain,
        overscan_bbox_key,
        source: resolved_source,
        ts: r_ts,
        year: r_yr,
        zoom_tag,
      }
    }
  } else if (is_active && resolved_borders_data) {
    let r_ts = resolveBordersTimestamp(resolved_borders_data, target_ts)
    if (is_playing && prev_disp && prev_disp.data && target_ts >= prev_disp.ts && r_ts < prev_disp.ts) {
      resolved_borders_data = prev_disp.data
      resolved_domain = prev_disp.domain ?? resolved_domain
      resolved_source = prev_disp.source ?? resolved_source
      r_ts = prev_disp.ts
    }
    let r_yr = resolved_borders_data?.year ?? effective_year
    last_displayed_borders_ref.current = {
      data: resolved_borders_data,
      dataset,
      domain: resolved_domain,
      overscan_bbox_key,
      source: resolved_source,
      ts: r_ts,
      year: r_yr,
      zoom_tag,
    }
  }

  //Return statement
  return useMemo(() => ({
    bordersData: resolved_borders_data,
    domain: resolved_domain,
    error,
    isLoading: is_loading,
    source: resolved_source,
    year: timeline_year,
  }), [resolved_borders_data, resolved_domain, error, is_loading, resolved_source, timeline_year])
}
