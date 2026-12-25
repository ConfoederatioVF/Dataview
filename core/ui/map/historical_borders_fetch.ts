import type { HistoricalBordersResponse } from '@server/AtlasBordersService'
import { parseDvsbWirePacket, type SubadminBinarySlice } from '@framework/atlas/dvsb_format.ts'
import { normaliseBorderDatasetId, type ProjectionType } from '@framework/geopng/types.ts'
import {
  buildAtlasSingleBorderUrl, client_borders_cache, client_in_flight_fetches,
  type ClientInFlightEntry, deleteClientBordersCacheEntry,
  type HistoricalBordersCollection, isBinaryBorderDataset, isSubadminBorderDataset,
  parseStrokeHexRgba, resolveSubadminZoomTag, setClientBordersCacheEntry,
  type SubadminLoadedState, wrapBinarySliceAsBordersCollection,
} from './historical_borders_cache.ts'
import {
  fetchAndDecodeBordersInWorker, scheduleSubadminRefreshPoll,
} from './use_atlas_borders_worker.ts'

/**
 * Asynchronously fetches and caches historical borders (zero-JSON DVSB binary for subadmin layers),
 * coalescing concurrent identical requests and preserving GPU-resident timeline pool entries.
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
  let bbox_key = sub_opts.bbox ? sub_opts.bbox.join(',') : ''
  let is_bin = isBinaryBorderDataset(dataset)
  let is_sub = isSubadminBorderDataset(dataset)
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
          let existing_gpu = client_borders_cache.get(cache_key)
          let has_existing_pool = Boolean(
            existing_gpu?.binary?.gpu_timeline_pool &&
            existing_gpu.binary.gpu_timeline_frame_idx !== undefined &&
            existing_gpu.binary.gpu_timeline_frame_idx >= 0
          )
          let incoming_has_pool = Boolean(
            data.binary?.gpu_timeline_pool &&
            data.binary.gpu_timeline_frame_idx !== undefined &&
            data.binary.gpu_timeline_frame_idx >= 0
          )
          if (has_existing_pool && !incoming_has_pool)
            return existing_gpu!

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

        //Return statement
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

    //Return statement
    return result
  } finally {
    if (signal)
      signal.removeEventListener('abort', onAbort)
  }
}
