/**
 * Deterministic client-side Render Driver hook mounted exclusively when `?render_driver=1`.
 *
 * Exposes `window.__dataviewRenderDriver` to orchestrate Chromium-identical 3840x2160 regional
 * video rendering:
 * - Loads any `dataview_map_settings_v1` JSON via Dataview's native `handleImportSettings`.
 * - Pops out `<OverlayDatePanel>` (`timeline_collapsed = true`) and hides interactive chrome
 *   (`ui_visible = false`) while preserving live playback semantics (`is_playing = true`).
 * - Executes lossless sparse map dirty-flag checks so unchanged map frames skip Deck.gl & React
 *   entirely (~90-98% skip rate in Chunks 2-7) while drawing Overlay Graphs + Date every frame.
 * - Enforces a strict readiness barrier across rasters, historical borders, Stadestér, basemap,
 *   fonts, and all Overlay Graph caches on every map transition.
 *
 * @module core/framework/video_render/use_render_driver
 */

import { useEffect, useRef } from 'react'
import {
  isNativeNamesActive,
  type HistoricalBordersConfig,
  type OverlayDateConfig,
  type OverlayGraphConfig,
  type StadesterConfig,
} from '../geopng/types.ts'
import { resolveStadesterPlaybackWindow, snapYearToAlignedWindow } from '../stadester/stadester_timeline_registry.ts'
import { UfDate } from '../utils/uf_date.ts'
import type { ParsedDataLayer } from '../../server/layer_parser.ts'
import {
  compilePlaybackSchedule,
  computeScheduleDurationSec,
  evaluateScheduleAtElapsedSec,
  type CompiledScheduleSegment,
  type PlaybackSchedulerConfig,
} from '../../ui/bottombar/playback_scheduler_utils.ts'
import {
  computeEffectivePlaybackSpeed,
  fromContinuousTimelineYear,
} from '../../ui/bottombar/timeline_speed_utils.ts'
import type { MapSettingsImportOutcome } from '../../ui/use_app_settings_io.ts'
import {
  type DataviewRenderDriverApi,
  type RenderCountdownState,
  type RenderDriverDiagnostics,
  type RenderEncoderSink,
  type RenderSingleFrameResult,
  type RenderSliceSpec,
  type RenderSliceStats,
} from './render_driver_types.ts'
import { WebGlNv12EncoderSink } from './render_encoder_nv12.ts'
import { WebCodecsEncoderSink } from './render_encoder_webcodecs.ts'
import {
  getRegisteredOverlayWindowHandles,
  RenderFrameCompositor,
} from './render_frame_compositor.ts'
import { isVideoRenderAllowedInBrowser } from './video_render_port_guard.ts'

export interface UseRenderDriverOptions {
  activeLayerId: string | null
  basemap: string
  enabledRasterIds: string[]
  handleImportSettings: (arg0_raw_json: string) => MapSettingsImportOutcome
  historicalBordersConfig: HistoricalBordersConfig
  isLightMode: boolean
  isLoadingRaster: boolean
  isLoadingSecondaryRaster: boolean
  isRenderDriver: boolean
  landSurfaceMode: 'raster' | 'vector'
  layers: Record<string, ParsedDataLayer>
  overlayDateConfig: OverlayDateConfig
  overlayGraphConfig: OverlayGraphConfig
  playbackScheduler: PlaybackSchedulerConfig
  setIsPlaying: React.Dispatch<React.SetStateAction<boolean>>
  setRenderCountdown: React.Dispatch<React.SetStateAction<RenderCountdownState>>
  setTimelineCollapsed: React.Dispatch<React.SetStateAction<boolean>>
  setTimelineYear: React.Dispatch<React.SetStateAction<number>>
  setUiVisible: React.Dispatch<React.SetStateAction<boolean>>
  snapToKeyframes: boolean
  stadesterConfig: StadesterConfig
  syncMonthWithTimeline: boolean
  timelineYear: number
}

interface ExpectedMapStateKey {
  borderDay: number
  borderMonth: number
  borderTargetTs: number
  borderYear: number
  isAnnualBorders: boolean
  nativeNamesYear: number
  rasterSig: string
  stadesterYear: number
}


/**
 * Resolves the exact keyframe signature across all enabled raster layers at `arg1_year`
 * during live playback (`is_live_playback = true`, matching `useMultiRasterPipeline`).
 *
 * @param {string[]} arg0_raster_ids
 * @param {number} arg1_year
 * @param {Record<string, ParsedDataLayer>} arg2_layers
 * @param {boolean} arg3_snap
 * @param {boolean} arg4_sync_month
 * @param {number} arg5_playback_speed
 *
 * @returns {string}
 */
function computeRasterKeyframeSignature (
  arg0_raster_ids: string[],
  arg1_year: number,
  arg2_layers: Record<string, ParsedDataLayer>,
  arg3_snap: boolean,
  arg4_land_surface_mode: 'raster' | 'vector'
): string {
  //Convert from parameters
  let land_surface_mode = arg4_land_surface_mode
  let layers = arg2_layers
  let raster_ids = arg0_raster_ids
  let snap = arg3_snap
  let year = arg1_year

  //Guard clauses
  if (!raster_ids || raster_ids.length === 0)
    return ''

  //Declare local instance variables
  let parts: string[] = []

  //Function body
  for (let i = 0; i < raster_ids.length; i++) {
    let rid = raster_ids[i]
    if (rid === 'land_surface' && land_surface_mode === 'vector')
      continue
    let layer = layers[rid]
    if (!layer && rid.includes('.')) {
      let parent = layers[rid.split('.')[0]]
      if (parent?.sub_layers)
        layer = parent.sub_layers.find((arg0_s) => arg0_s.id === rid) as ParsedDataLayer
    }
    if (!layer || String(layer.type || '').startsWith('vector.'))
      continue
    let years = layer.available_years || (layer as any).years || []
    if (years.length === 0) {
      parts.push(`${rid}:static`)
      continue
    }
    let prev_yr = years[0]
    let next_yr = years[years.length - 1]
    for (let x = 0; x < years.length; x++) {
      if (years[x] <= year)
        prev_yr = years[x]
      if (years[x] >= year) {
        next_yr = years[x]
        break
      }
    }
    let primary_yr = snap
      ? (Math.abs(year - prev_yr) <= Math.abs(year - next_yr) ? prev_yr : next_yr)
      : prev_yr
    parts.push(`${rid}:${primary_yr}`)
  }

  //Return statement
  return parts.join('|')
}


/**
 * Computes the exact lossless map-state signature for a target timeline year and speed.
 *
 * @param {number} arg0_year
 * @param {number} arg1_playback_speed
 * @param {number} arg2_playback_yps
 * @param {UseRenderDriverOptions} arg3_opts
 *
 * @returns {ExpectedMapStateKey}
 */
function computeExpectedMapState (
  arg0_year: number,
  arg1_playback_speed: number,
  arg2_playback_yps: number,
  arg3_opts: UseRenderDriverOptions
): ExpectedMapStateKey {
  //Convert from parameters
  let opts = arg3_opts
  let playback_speed = arg1_playback_speed
  let playback_yps = arg2_playback_yps
  let year = arg0_year

  //Declare local instance variables
  let d_obj = UfDate.fromFractionalYear(year)
  let raw_year = d_obj.year === 0 ? 1 : d_obj.year
  let is_annual = playback_speed > 0.1
  let b_year = raw_year

  //Function body
  if (is_annual) {
    let win = resolveStadesterPlaybackWindow(raw_year, false, false, playback_yps)
    if (win.step > 1)
      b_year = snapYearToAlignedWindow(raw_year, win)
  }

  let border_ds = opts.historicalBordersConfig?.dataset || 'adm_unified_borders'
  let is_subadmin = border_ds.includes('adm') || border_ds === 'subadmin_borders'
  let b_month = is_annual ? 1 : (is_subadmin ? d_obj.month : (b_year < 1886 ? 1 : d_obj.month))
  let b_day = is_annual ? 1 : (is_subadmin ? d_obj.day : (b_year < 1886 ? 1 : d_obj.day))
  let b_target_ts = UfDate.getTimestamp({
    day: b_day,
    hour: 0,
    minute: 0,
    month: b_month,
    year: b_year,
  })

  let active_raster_ids = opts.enabledRasterIds.length > 0
    ? opts.enabledRasterIds
    : (opts.activeLayerId ? [opts.activeLayerId] : [])
  let raster_sig = computeRasterKeyframeSignature(
    active_raster_ids,
    year,
    opts.layers,
    opts.snapToKeyframes,
    opts.landSurfaceMode
  )
  let native_names_year = year < 0 ? Math.floor(year) : Math.max(1, Math.floor(year))

  //Return statement
  return {
    borderDay: b_day,
    borderMonth: b_month,
    borderTargetTs: b_target_ts,
    borderYear: b_year,
    isAnnualBorders: is_annual,
    nativeNamesYear: native_names_year,
    rasterSig: raster_sig,
    stadesterYear: raw_year,
  }
}


/**
 * Checks whether the currently rendered map state already covers `arg0_next` without requiring
 * a React or Deck.gl redraw (100% lossless via border validity intervals + raster/Stadestér/native keys).
 *
 * @param {ExpectedMapStateKey} arg0_next
 * @param {ExpectedMapStateKey | null} arg1_prev
 * @param {UseRenderDriverOptions} arg2_opts
 *
 * @returns {boolean}
 */
function doesCurrentMapStateCover (
  arg0_next: ExpectedMapStateKey,
  arg1_prev: ExpectedMapStateKey | null,
  arg2_opts: UseRenderDriverOptions
): boolean {
  //Convert from parameters
  let next = arg0_next
  let opts = arg2_opts
  let prev = arg1_prev

  //Guard clauses
  if (!prev)
    return false

  //Function body
  if (next.rasterSig !== prev.rasterSig)
    return false
  if (opts.stadesterConfig.enabled && next.stadesterYear !== prev.stadesterYear)
    return false
  if (isNativeNamesActive(opts.historicalBordersConfig) && next.nativeNamesYear !== prev.nativeNamesYear)
    return false

  if (opts.historicalBordersConfig.enabled) {
    let win_any = window as any
    let r_status = win_any.__renderDriverStatus
    let v_from = typeof r_status?.borderValidFromTs === 'number' ? r_status.borderValidFromTs : NaN
    let v_until = typeof r_status?.borderValidUntilTs === 'number' ? r_status.borderValidUntilTs : NaN

    if (next.borderYear < -3500 && prev.borderYear < -3500) {
      //No historical border polygons exist before 3500BC
    } else if (Number.isFinite(v_from) && Number.isFinite(v_until) && v_until > v_from) {
      if (next.borderTargetTs < v_from || next.borderTargetTs >= v_until)
        return false
    } else if (
      next.borderYear !== prev.borderYear ||
      next.borderMonth !== prev.borderMonth ||
      next.borderDay !== prev.borderDay
    ) {
      return false
    }
  }

  //Return statement
  return true
}


/**
 * Mounts `window.__dataviewRenderDriver` strictly when `?render_driver=1` is active.
 *
 * @param {UseRenderDriverOptions} arg0_options
 *
 * @returns {void}
 */
export function useRenderDriver (arg0_options: UseRenderDriverOptions): void {
  //Convert from parameters
  let opts_ref = useRef<UseRenderDriverOptions>(arg0_options)
  opts_ref.current = arg0_options

  //Declare local instance variables
  let compiled_schedule_ref = useRef<CompiledScheduleSegment[]>([])
  let last_rendered_map_key_ref = useRef<ExpectedMapStateKey | null>(null)

  //Function body
  useEffect(() => {
    if (!opts_ref.current.isRenderDriver || !isVideoRenderAllowedInBrowser() || typeof window === 'undefined')
      return

    let readDiagnostics = (): RenderDriverDiagnostics => {
      let cur = opts_ref.current
      let win_any = window as any
      let og = win_any.__ogCaptureStatus || {}
      let rs = win_any.__renderDriverStatus || {}
      let handles = getRegisteredOverlayWindowHandles()
      let all_windows_ready = !cur.overlayGraphConfig.enabled || (
        handles.length > 0 &&
        handles.every((arg0_h) => arg0_h.isReady())
      )
      return {
        basemapReady: Boolean(og.basemapReady),
        borderValidFromTs: typeof rs.borderValidFromTs === 'number' ? rs.borderValidFromTs : null,
        borderValidUntilTs: typeof rs.borderValidUntilTs === 'number' ? rs.borderValidUntilTs : null,
        borderYear: typeof win_any.__borderRenderedYear === 'number' ? win_any.__borderRenderedYear : null,
        bordersReady: !cur.historicalBordersConfig.enabled || Boolean(og.bordersReady),
        deckRenderCount: Number(win_any.__deckRenderCount || 0),
        fontsReady: Boolean(og.fontsReady !== false && (!document.fonts || document.fonts.status === 'loaded')),
        layersLoaded: Boolean(win_any.__layersLoaded),
        multiRasterReady: !cur.isLoadingRaster && !cur.isLoadingSecondaryRaster && Boolean(rs.multiRasterReady !== false),
        overlayWindowsCount: handles.length,
        overlayWindowsReady: all_windows_ready,
        stadesterCalculating: Boolean(win_any.__stadesterCalculating),
        stadesterRenderedYear: typeof win_any.__stadesterRenderedYear === 'number' ? win_any.__stadesterRenderedYear : null,
        timelineYear: cur.timelineYear,
      }
    }

    let yield_channel = typeof MessageChannel !== 'undefined' ? new MessageChannel() : null
    let yield_waiters: Array<() => void> = []
    if (yield_channel) {
      yield_channel.port1.onmessage = () => {
        let pending = yield_waiters
        yield_waiters = []
        for (let i = 0; i < pending.length; i++)
          pending[i]()
      }
    }
    let yieldMacrotask = (): Promise<void> => {
      if (!yield_channel)
        return new Promise<void>((arg0_resolve) => setTimeout(arg0_resolve, 0))
      return new Promise<void>((arg0_resolve) => {
        yield_waiters.push(arg0_resolve)
        if (yield_waiters.length === 1)
          yield_channel.port2.postMessage(0)
      })
    }

    let forceDeckRedraw = (): void => {
      try {
        let deck_wrap = (window as any).deck
        let deck_inst = (deck_wrap && deck_wrap.deck) ? deck_wrap.deck : deck_wrap
        if (deck_inst?.layerManager && typeof deck_inst.layerManager.updateLayers === 'function')
          deck_inst.layerManager.updateLayers()
        if (deck_inst && typeof deck_inst._drawLayers === 'function')
          deck_inst._drawLayers('render-driver-sync')
        else if (deck_inst && typeof deck_inst.redraw === 'function')
          deck_inst.redraw('render-driver-frame')
      } catch {}
    }

    let waitForTwoRafs = (): Promise<void> => {
      return new Promise<void>((arg0_resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => arg0_resolve()))
      })
    }

    let waitForMapReadyAt = async (
      arg0_expected: ExpectedMapStateKey,
      arg1_timeout_ms: number,
      arg2_require_basemap_and_overlays: boolean,
      arg3_is_preroll: boolean = false
    ): Promise<void> => {
      let expected = arg0_expected
      let is_preroll = arg3_is_preroll
      let require_initial = arg2_require_basemap_and_overlays
      let start_ms = performance.now()
      let timeout_ms = Math.max(2000, arg1_timeout_ms || 30000)
      let win_any = window as any

      //Yield a zero-VSync macrotask so React commits state & effects immediately (< 0,1 ms instead of 17 ms rAF)
      await yieldMacrotask()
      let fast_spins = 0
      let initial_deck_count = Number(win_any.__deckRenderCount || 0)

      for (; (performance.now() - start_ms) < timeout_ms;) {
        let cur = opts_ref.current
        let diag = readDiagnostics()

        let borders_ok = true
        let border_data_ready = true
        if (!is_preroll && cur.historicalBordersConfig.enabled) {
          let v_from = diag.borderValidFromTs
          let v_until = diag.borderValidUntilTs
          let has_valid_interval = (
            v_from !== null &&
            v_until !== null &&
            v_until > v_from
          )
          let covers_ts = (
            has_valid_interval &&
            expected.borderTargetTs >= v_from! &&
            expected.borderTargetTs < v_until!
          )
          let expected_tag = (win_any.__renderDriverStatus?.borderTag ?? null)
          let deck_tag_ok = (
            expected_tag === null ||
            win_any.__deckRenderedBorderTag === expected_tag
          )
          let deck_border_synced = (
            is_preroll ||
            (
              win_any.__deckRenderedBorderYear !== null &&
              win_any.__deckRenderedBorderYear === diag.borderYear &&
              deck_tag_ok
            )
          )
          if (expected.borderYear < -3500) {
            //Accept either a pre-3500 year tag OR an explicit covering validity interval (e.g. empty
            //pre-3500 slice with valid_from_ts = -1e15, valid_until_ts = -3500-01-01, year = -3500).
            let pre_border_ok = (
              covers_ts ||
              (diag.borderYear !== null && diag.borderYear < -3500)
            )
            border_data_ready = diag.bordersReady && pre_border_ok
            borders_ok = border_data_ready && deck_border_synced
          } else if (!expected.isAnnualBorders && has_valid_interval) {
            //For sub-annual borders (`!isAnnualBorders`), require exact timestamp-interval coverage so
            //same-year border changes never exit prematurely before the new slice arrives.
            border_data_ready = diag.bordersReady && covers_ts
            borders_ok = border_data_ready && deck_border_synced
          } else {
            let matches_year = (
              diag.borderYear === expected.borderYear &&
              (is_preroll || win_any.__deckRenderedBorderYear === expected.borderYear)
            )
            border_data_ready = diag.bordersReady && (covers_ts || diag.borderYear === expected.borderYear)
            borders_ok = diag.bordersReady && (covers_ts || matches_year) && deck_border_synced
          }
        }

        let rs = win_any.__renderDriverStatus || {}
        let target_stad_year = typeof rs.stadesterExpectedYear === 'number'
          ? rs.stadesterExpectedYear
          : expected.stadesterYear
        let stadester_labels_ok = !cur.stadesterConfig.showLabels || (win_any.__stadesterPointCount || 0) === 0 || (win_any.__stadesterLabelCount || 0) > 0
        let stadester_data_ok = !cur.stadesterConfig.enabled || (
          !diag.stadesterCalculating &&
          !rs.stadesterTimelinePending &&
          !rs.stadesterViewportStreamPending &&
          !rs.stadesterBordersPending &&
          stadester_labels_ok &&
          diag.stadesterRenderedYear === target_stad_year
        )
        let stadester_deck_ok = !cur.stadesterConfig.enabled || is_preroll || (win_any.__deckRenderedStadesterYear === target_stad_year)
        let stadester_ok = stadester_data_ok && stadester_deck_ok

        let loaded_raster_sig = typeof rs.loadedRasterSig === 'string' ? rs.loadedRasterSig : ''
        let rasters_data_ok = is_preroll || (
          diag.multiRasterReady &&
          (!expected.rasterSig || loaded_raster_sig === expected.rasterSig)
        )
        let rasters_deck_ok = (
          is_preroll ||
          !expected.rasterSig ||
          win_any.__deckRenderedRasterSig === expected.rasterSig
        )
        let rasters_ok = rasters_data_ok && rasters_deck_ok

        let need_native_names = isNativeNamesActive(cur.historicalBordersConfig)
        let native_names_data_ok = !need_native_names || Boolean(rs.nativeNamesReady)
        let native_names_deck_ok = is_preroll || !need_native_names || Boolean(win_any.__deckRenderedNativeNamesReady)
        let native_names_ok = native_names_data_ok && native_names_deck_ok

        let overlays_ok = !require_initial || diag.overlayWindowsReady
        let basemap_ok = !require_initial || diag.basemapReady
        let fonts_ok = !require_initial || diag.fontsReady
        let commit_rev_ok = (
          is_preroll ||
          (
            typeof win_any.__mapCommittedRev === 'number' &&
            win_any.__deckRenderedCommitRev === win_any.__mapCommittedRev &&
            (
              !cur.historicalBordersConfig.enabled ||
              win_any.__mapCommittedBorderTag === (rs.borderTag ?? null)
            )
          )
        )

        //Once React has committed the target data/layers into <DeckGL> (useLayoutEffect),
        //invoke synchronous WebGL2 draw immediately (zero 17 ms VSync wait and zero stale-frame race!)
        if (
          !is_preroll &&
          diag.layersLoaded &&
          rasters_data_ok &&
          stadester_data_ok &&
          border_data_ready &&
          native_names_data_ok &&
          (!rasters_deck_ok || !stadester_deck_ok || !borders_ok || !native_names_deck_ok || !commit_rev_ok)
        ) {
          forceDeckRedraw()
          await yieldMacrotask()
          fast_spins = 0
          continue
        }

        if (diag.layersLoaded && borders_ok && stadester_ok && rasters_ok && native_names_ok && overlays_ok && basemap_ok && fonts_ok && commit_rev_ok) {
          if (is_preroll) {
            await yieldMacrotask()
            return
          }
          //Guarantee WebGL2 framebuffer reflects the exact committed revision before compositor snapshot
          if (
            Number(win_any.__deckRenderCount || 0) <= initial_deck_count ||
            win_any.__deckRenderedCommitRev !== win_any.__mapCommittedRev
          ) {
            forceDeckRedraw()
          }
          return
        }

        //Spin via zero-clamp MessageChannel macrotasks for the first 80 ms (avoiding Windows 15,6 ms
        //setTimeout timer tick during fast local worker/GPU commits) before yielding gently.
        if (fast_spins < 240 && (performance.now() - start_ms) < 80) {
          fast_spins++
          await yieldMacrotask()
        } else {
          await new Promise<void>((arg0_resolve) => setTimeout(arg0_resolve, 1))
        }
      }

      //Final redraw even on timeout so caller never gets an empty buffer
      let rs_fail = win_any.__renderDriverStatus || {}
      console.warn('[RenderDriver] Readiness barrier timed out; continuing with latest committed frame:', JSON.stringify({
        deckRasterSig: win_any.__deckRenderedRasterSig || '',
        diag: readDiagnostics(),
        expectedRasterSig: expected.rasterSig,
        expectedYear: expected.borderYear,
        loadedRasterSig: rs_fail.loadedRasterSig || '',
        nativeNamesReady: Boolean(rs_fail.nativeNamesReady),
        rev: win_any.__mapCommittedRev,
        dRev: win_any.__deckRenderedCommitRev,
      }))
      forceDeckRedraw()
      await waitForTwoRafs()
    }

    let stepMapToYear = async (
      arg0_year: number,
      arg1_playback_speed: number,
      arg2_playback_yps: number,
      arg3_timeout_ms: number,
      arg4_force_update: boolean,
      arg5_require_initial: boolean,
      arg6_is_preroll: boolean = false
    ): Promise<boolean> => {
      let cur = opts_ref.current
      let expected = computeExpectedMapState(arg0_year, arg1_playback_speed, arg2_playback_yps, cur)
      if (!arg4_force_update && doesCurrentMapStateCover(expected, last_rendered_map_key_ref.current, cur))
        return false

      cur.setTimelineYear(arg0_year)
      await waitForMapReadyAt(expected, arg3_timeout_ms, arg5_require_initial, arg6_is_preroll)
      last_rendered_map_key_ref.current = expected
      return true
    }

    let api: DataviewRenderDriverApi = {
      captureCompositeFrameAtElapsedSec: async (arg0_elapsed_sec, arg1_options) => {
        let t0 = performance.now()
        let cur = opts_ref.current
        let opts = arg1_options || {}
        let dpr = opts.dpr || window.devicePixelRatio || 1.5
        let width = opts.width || Math.round(window.innerWidth*dpr)
        let height = opts.height || Math.round(window.innerHeight*dpr)
        let schedule = compiled_schedule_ref.current
        if (schedule.length === 0)
          schedule = compilePlaybackSchedule(cur.playbackScheduler.items)

        //Optional pre-roll to settle Stadestér temporal label hysteresis identically to continuous playback
        let preroll = opts.prerollSteps || []
        if (preroll.length > 0) {
          ;(window as any).__renderDriverIsPreroll = true
          try {
            for (let i = 0; i < preroll.length; i++) {
              let ps = preroll[i]
              await stepMapToYear(ps.year, ps.playbackSpeed, ps.playbackYearsPerSec, 30000, true, i === 0, true)
            }
          } finally {
            ;(window as any).__renderDriverIsPreroll = false
          }
        }

        let tick = evaluateScheduleAtElapsedSec(arg0_elapsed_sec, schedule, false)
        let has_intervals = schedule.some((arg0_s) => arg0_s.kind === 'interval')
        let year = has_intervals ? fromContinuousTimelineYear(tick.nextCont) : cur.timelineYear
        let active_seg = schedule.find((arg0_s) => arg0_s.id === tick.activeItemId) || null
        let seg = (active_seg && active_seg.kind === 'interval')
          ? active_seg
          : (schedule.find((arg0_s) => arg0_s.kind === 'interval') || null)
        let yps = (seg && seg.yps > 0) ? seg.yps : 1
        let eff_spd = seg ? computeEffectivePlaybackSpeed('custom', 1, seg.speed) : 1

        cur.setRenderCountdown({
          remainingSec: tick.countdownRemainingSec,
          totalSec: tick.countdownTotalSec,
        })
        await stepMapToYear(year, eff_spd, yps, 30000, true, true)

        let compositor = new RenderFrameCompositor(width, height, dpr)
        compositor.syncLayoutFromDom(opts_ref.current.overlayDateConfig, opts_ref.current.isLightMode)
        compositor.composeFrame(
          year,
          opts_ref.current.overlayDateConfig,
          opts_ref.current.isLightMode,
          { remainingSec: tick.countdownRemainingSec, totalSec: tick.countdownTotalSec },
          true
        )
        let data_url = compositor.canvas.toDataURL('image/png')
        compositor.dispose()

        return {
          dataUrl: data_url,
          diagnostics: readDiagnostics(),
          height,
          renderMs: performance.now() - t0,
          width,
        }
      },

      getDiagnostics: () => readDiagnostics(),

      loadSettingsJson: async (arg0_raw_json: string, arg1_options?: { initialYear?: number; skipInitialSeek?: boolean }) => {
        let cur = opts_ref.current
        let initial_year_opt = (typeof arg1_options?.initialYear === 'number' && Number.isFinite(arg1_options.initialYear))
          ? arg1_options.initialYear
          : null
        let skip_initial_seek = Boolean(arg1_options?.skipInitialSeek)
        last_rendered_map_key_ref.current = null

        //Wait for layer registry hydration before importing settings
        for (let i = 0; i < 400 && !(window as any).__layersLoaded; i++)
          await new Promise<void>((arg0_resolve) => setTimeout(arg0_resolve, 25))

        //Pre-parse target start year before React commits so we override any stale `urlState.timelineYear`
        //(e.g. 1854.6 in world.json) synchronously in the very same React state batch, preventing wasted
        //fetches of stale rasters/borders before the schedule starts.
        let batch_init_year = initial_year_opt
        if (batch_init_year === null) {
          try {
            let parsed_raw = JSON.parse(arg0_raw_json)
            let raw_items = parsed_raw?.localStorage?.userSettings?.timeline?.playbackScheduler?.items
            if (Array.isArray(raw_items) && raw_items.length > 0) {
              let raw_sched = compilePlaybackSchedule(raw_items)
              let first_iv = raw_sched.find((arg0_s) => arg0_s.kind === 'interval')
              if (first_iv)
                batch_init_year = fromContinuousTimelineYear(first_iv.startCont)
            }
          } catch {}
        }

        let outcome = cur.handleImportSettings(arg0_raw_json)
        if (!outcome.ok)
          throw new Error(`[RenderDriver] Failed importing settings JSON: ${outcome.error || 'unknown error'}`)

        if (batch_init_year !== null)
          cur.setTimelineYear(batch_init_year)

        //Pop out Overlay Date from Timeline and hide interactive UI chrome identically to Chromium recording
        cur.setTimelineCollapsed(true)
        cur.setUiVisible(false)
        cur.setIsPlaying(true)
        cur.setRenderCountdown({ remainingSec: null, totalSec: 0 })

        //Wait for React commit + Karla fonts
        await waitForTwoRafs()
        if (document.fonts && document.fonts.ready) {
          await Promise.race([
            document.fonts.ready,
            new Promise<void>((arg0_resolve) => setTimeout(arg0_resolve, 4000)),
          ])
        }

        let parsed_sched = compilePlaybackSchedule(opts_ref.current.playbackScheduler.items)
        compiled_schedule_ref.current = parsed_sched

        //Seek to start of schedule unless worker pool will immediately seek to its assigned slice start
        if (!skip_initial_seek && parsed_sched.length > 0) {
          let tick0 = evaluateScheduleAtElapsedSec(0, parsed_sched, false)
          let first_interval = parsed_sched.find((arg0_s) => arg0_s.kind === 'interval')
          let init_year = first_interval ? fromContinuousTimelineYear(tick0.nextCont) : opts_ref.current.timelineYear
          let init_spd = first_interval ? computeEffectivePlaybackSpeed('custom', 1, first_interval.speed) : 1
          let init_yps = first_interval ? first_interval.yps : 1
          await stepMapToYear(init_year, init_spd, init_yps, 45000, true, true)
        }

        return {
          compiledSegmentCount: parsed_sched.length,
          ok: true,
          totalDurationSec: computeScheduleDurationSec(parsed_sched),
        }
      },

      renderSlice: async (arg0_spec: RenderSliceSpec) => {
        let spec = arg0_spec
        let wall_t0 = performance.now()
        let schedule = compiled_schedule_ref.current
        if (schedule.length === 0)
          schedule = compilePlaybackSchedule(opts_ref.current.playbackScheduler.items)

        let total_frames = Math.max(0, spec.endFrameExclusive - spec.startFrame)
        let compositor = new RenderFrameCompositor(spec.width, spec.height, spec.dpr)
        let sink: RenderEncoderSink = spec.backend === 'webgl-nv12-ffmpeg'
          ? new WebGlNv12EncoderSink({
              height: spec.height,
              width: spec.width,
              wsUrl: spec.wsUrl,
            })
          : new WebCodecsEncoderSink({
              bitrateBps: spec.bitrateBps,
              codec: spec.codec,
              cq: spec.cq,
              fpsDen: spec.fpsDen,
              fpsNum: spec.fpsNum,
              height: spec.height,
              width: spec.width,
              wsUrl: spec.wsUrl,
            })

        let cached_map_frames = 0
        let composite_ms_total = 0
        let date_draw_ms_total = 0
        let encode_ms_total = 0
        let map_wait_ms_total = 0
        let overlay_draw_ms_total = 0
        let skipped_identical_frames = 0
        let unique_map_frames = 0

        try {
          await sink.init()

          //Pre-roll chronological years to warm Stadestér label temporal hysteresis smoothly across slice seams
          if (spec.prerollSteps.length > 0) {
            ;(window as any).__renderDriverIsPreroll = true
            try {
              for (let i = 0; i < spec.prerollSteps.length; i++) {
                let ps = spec.prerollSteps[i]
                await stepMapToYear(ps.year, ps.playbackSpeed, ps.playbackYearsPerSec, spec.frameReadyTimeoutMs, true, i === 0, true)
              }
            } finally {
              ;(window as any).__renderDriverIsPreroll = false
            }
          }

          let prev_frame_visual_sig = ''
          let has_intervals = schedule.some((arg0_s) => arg0_s.kind === 'interval')

          for (let local_i = 0; local_i < total_frames; local_i++) {
            let global_frame = spec.startFrame + local_i
            let elapsed_sec = (global_frame*spec.fpsDen)/spec.fpsNum
            let tick = evaluateScheduleAtElapsedSec(elapsed_sec, schedule, false)
            let year = has_intervals ? fromContinuousTimelineYear(tick.nextCont) : opts_ref.current.timelineYear
            let active_seg = schedule.find((arg0_s) => arg0_s.id === tick.activeItemId) || null
            let seg = (active_seg && active_seg.kind === 'interval')
              ? active_seg
              : (schedule.find((arg0_s) => arg0_s.kind === 'interval') || null)
            let yps = (seg && seg.yps > 0) ? seg.yps : 1
            let eff_spd = seg ? computeEffectivePlaybackSpeed('custom', 1, seg.speed) : 1

            let t_map0 = performance.now()
            let map_updated = await stepMapToYear(
              year,
              eff_spd,
              yps,
              spec.frameReadyTimeoutMs,
              local_i === 0,
              local_i === 0
            )
            map_wait_ms_total += performance.now() - t_map0

            //Measure DOM overlay window & date layout ONLY AFTER frame 0's complete initial state
            //(rasters, borders, Stadestér, native names, basemap, overlays, fonts) has fully loaded.
            if (local_i === 0)
              compositor.syncLayoutFromDom(opts_ref.current.overlayDateConfig, opts_ref.current.isLightMode)

            if (map_updated)
              unique_map_frames++
            else
              cached_map_frames++

            let cd_bucket = tick.countdownRemainingSec !== null ? Math.round(tick.countdownRemainingSec*30) : -1
            let visual_sig = `${map_updated ? 'M1' : 'M0'}:${year.toFixed(6)}:${cd_bucket}`
            let is_identical_to_prev = local_i > 0 && !map_updated && visual_sig === prev_frame_visual_sig

            if (!is_identical_to_prev) {
              let timing = compositor.composeFrame(
                year,
                opts_ref.current.overlayDateConfig,
                opts_ref.current.isLightMode,
                { remainingSec: tick.countdownRemainingSec, totalSec: tick.countdownTotalSec },
                map_updated
              )
              overlay_draw_ms_total += timing.overlayDrawMs
              date_draw_ms_total += timing.dateDrawMs
              composite_ms_total += timing.compositeMs
            } else {
              skipped_identical_frames++
            }
            prev_frame_visual_sig = visual_sig

            let is_keyframe = (local_i === 0) || (spec.gopFrames > 0 && (local_i % spec.gopFrames) === 0)
            let t_enc0 = performance.now()
            await sink.encodeCanvas(compositor.canvas, local_i, is_keyframe, is_identical_to_prev)
            encode_ms_total += performance.now() - t_enc0

            //Periodically yield a zero-clamp macrotask so Chromium's GPU/network queues stay responsive
            if ((local_i & 63) === 63)
              await yieldMacrotask()
          }

          let t_fl0 = performance.now()
          await sink.flush()
          encode_ms_total += performance.now() - t_fl0
        } finally {
          await sink.close()
          compositor.dispose()
        }

        let wall_ms = Math.max(1, performance.now() - wall_t0)
        let target_fps = spec.fpsNum/spec.fpsDen
        let measured_fps = (total_frames*1000)/wall_ms

        return {
          backendUsed: spec.backend,
          cachedMapFrames: cached_map_frames,
          compositeMs: Math.round(composite_ms_total*10)/10,
          dateDrawMs: Math.round(date_draw_ms_total*10)/10,
          encodeMs: Math.round(encode_ms_total*10)/10,
          fps: Math.round(measured_fps*100)/100,
          mapWaitMs: Math.round(map_wait_ms_total*10)/10,
          overlayDrawMs: Math.round(overlay_draw_ms_total*10)/10,
          realtimeMultiplier: Math.round((measured_fps/target_fps)*100)/100,
          skippedIdenticalFrames: skipped_identical_frames,
          sliceId: spec.sliceId,
          totalFrames: total_frames,
          uniqueMapFrames: unique_map_frames,
          wallMs: Math.round(wall_ms),
        }
      },

      seekToElapsedSec: async (arg0_elapsed_sec: number) => {
        let schedule = compiled_schedule_ref.current
        if (schedule.length === 0)
          schedule = compilePlaybackSchedule(opts_ref.current.playbackScheduler.items)
        let tick = evaluateScheduleAtElapsedSec(arg0_elapsed_sec, schedule, false)
        let has_intervals = schedule.some((arg0_s) => arg0_s.kind === 'interval')
        let year = has_intervals ? fromContinuousTimelineYear(tick.nextCont) : opts_ref.current.timelineYear
        let active_seg = schedule.find((arg0_s) => arg0_s.id === tick.activeItemId) || null
        let seg = (active_seg && active_seg.kind === 'interval')
          ? active_seg
          : (schedule.find((arg0_s) => arg0_s.kind === 'interval') || null)
        let yps = (seg && seg.yps > 0) ? seg.yps : 1
        let eff_spd = seg ? computeEffectivePlaybackSpeed('custom', 1, seg.speed) : 1
        opts_ref.current.setRenderCountdown({
          remainingSec: tick.countdownRemainingSec,
          totalSec: tick.countdownTotalSec,
        })
        await stepMapToYear(year, eff_spd, yps, 30000, true, true)
        return readDiagnostics()
      },
    }

    ;(window as any).__dataviewRenderDriver = api
    return () => {
      if ((window as any).__dataviewRenderDriver === api)
        delete (window as any).__dataviewRenderDriver
    }
  }, [])
}

