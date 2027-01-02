import React, { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback } from 'react'
import {
  DEFAULT_OVERLAY_DATE_CONFIG,
  type OverlayDateConfig,
  type OverlayGraphConfig,
} from '@framework/geopng/types.ts'
import { UfDate, type TimelineMilestone, type UfDateObject } from '@framework/utils/uf_date.ts'
import {
  computeMonthlyKeyframeStep,
  type MonthlyKeyframeContext,
} from '@framework/raster/monthly_keyframe_utils.ts'
import { getAppViewportSize, isMobileDesktopMode } from '@framework/utils/mobile_viewport.ts'
import { useUiSurfaceZ } from '@framework/utils/ui_surface_z.ts'
import { Icon } from '@ui/components/icon'
import { Slider } from '@ui/components/slider'
import { HistoricalDatePicker } from './historical_date_picker'
import { OverlayDatePanel } from './overlay_date_panel'
import { PlaybackCountdownOverlay } from './playback_countdown_overlay'
import { PlaybackSchedulerWindow } from './playback_scheduler_window'
import {
  DEFAULT_PLAYBACK_SCHEDULER_CONFIG,
  compilePlaybackSchedule,
  evaluateScheduleAtElapsedSec,
  resolveScheduleInitialElapsedSec,
  resolveSchedulerStartJumpYear,
  type CompiledScheduleSegment,
  type PlaybackSchedulerConfig,
} from './playback_scheduler_utils'
import { TimelineSettingsPopover } from './timeline_settings_popover'
import { useLocalisation } from '@localisation'
import {
  DEFAULT_CUSTOM_SPEED_INCREMENT,
  computeCustomIncrementYearsPerSec,
  fromContinuousTimelineYear,
  toContinuousTimelineYear,
  type CustomSpeedIncrement,
  type PlaybackSpeedMode,
} from './timeline_speed_utils'

export type { CustomSpeedIncrement, PlaybackSchedulerConfig, PlaybackSpeedMode }

export interface TimelineBarProps {
  availableKeyframes?: number[]
  currentYear: number
  customSpeedIncrement?: CustomSpeedIncrement
  frameSyncPendingRef?: React.MutableRefObject<boolean>
  isCollapsed?: boolean
  isHeadlessExport?: boolean
  isLightMode?: boolean
  isLoading?: boolean
  isLooping?: boolean
  isMobile?: boolean
  isPlaying: boolean
  isRenderDriver?: boolean
  isSchedulerOpen?: boolean
  isTimelapseExporting?: boolean
  maxYear?: number
  minYear?: number
  monthlyKeyframeContext?: MonthlyKeyframeContext | null
  onChangeCustomSpeedIncrement?: (arg0_inc: CustomSpeedIncrement) => void
  onChangeOverlayDateConfig?: React.Dispatch<React.SetStateAction<OverlayDateConfig>>
  onChangeOverlayGraphConfig?: React.Dispatch<React.SetStateAction<OverlayGraphConfig>>
  onChangePlaybackScheduler?: (arg0_cfg: PlaybackSchedulerConfig) => void
  onChangePlaybackSpeed?: (arg0_speed: number) => void
  onChangePlaybackSpeedMode?: (arg0_mode: PlaybackSpeedMode) => void
  onChangeYear: (arg0_year: number) => void
  onClose?: () => void
  onStepMonthlyKeyframe?: (arg0_year: number, arg1_month_key: string) => void
  onToggleCollapsed?: React.Dispatch<React.SetStateAction<boolean>>
  onToggleLoop?: React.Dispatch<React.SetStateAction<boolean>>
  onTogglePlay: () => void
  onToggleSchedulerOpen?: React.Dispatch<React.SetStateAction<boolean>>
  onToggleSnapToKeyframes?: (arg0_snap: boolean) => void
  overlayDateConfig?: OverlayDateConfig
  overlayGraphConfig?: OverlayGraphConfig
  playbackScheduler?: PlaybackSchedulerConfig
  playbackSpeed?: number
  playbackSpeedMode?: PlaybackSpeedMode
  renderCountdownOverride?: { remainingSec: number | null; totalSec: number }
  snapToKeyframes?: boolean
  style?: React.CSSProperties
  uiVisible?: boolean
}

/**
 * TimelineBar component docked at the bottom of Dataview for scrubbing through historical rasters.
 *
 * @param {TimelineBarProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let TimelineBar: React.FC<TimelineBarProps> = React.memo(function (arg0_props) {
  //Convert from parameters
  let props = arg0_props
  let {
    availableKeyframes: available_keyframes = [],
    currentYear: current_year,
    customSpeedIncrement: custom_speed_increment_prop,
    frameSyncPendingRef: frame_sync_pending_ref,
    isCollapsed: is_collapsed_prop,
    isHeadlessExport: is_headless_export = false,
    isLightMode: is_light_mode = false,
    isLoading: is_loading = false,
    isLooping: is_looping_prop,
    isMobile: is_mobile = false,
    isPlaying: is_playing,
    isRenderDriver: is_render_driver = false,
    isSchedulerOpen: is_scheduler_open_prop,
    isTimelapseExporting: is_timelapse_exporting = false,
    maxYear: raw_max_year,
    minYear: min_year = -10000,
    monthlyKeyframeContext: monthly_keyframe_context = null,
    onChangeCustomSpeedIncrement: on_change_custom_speed_increment,
    onChangeOverlayDateConfig: on_change_overlay_date_config,
    onChangeOverlayGraphConfig: on_change_overlay_graph_config,
    onChangePlaybackScheduler: on_change_playback_scheduler,
    onChangePlaybackSpeed: on_change_playback_speed,
    onChangePlaybackSpeedMode: on_change_playback_speed_mode,
    onChangeYear: on_change_year,
    onClose: on_close,
    onStepMonthlyKeyframe: on_step_monthly_keyframe,
    onToggleCollapsed: on_toggle_collapsed,
    onToggleLoop: on_toggle_loop,
    onTogglePlay: on_toggle_play,
    onToggleSchedulerOpen: on_toggle_scheduler_open,
    onToggleSnapToKeyframes: on_toggle_snap_to_keyframes,
    overlayDateConfig: overlay_date_config_prop,
    overlayGraphConfig: overlay_graph_config_prop,
    playbackScheduler: playback_scheduler_prop,
    playbackSpeed: playback_speed = 1,
    playbackSpeedMode: playback_speed_mode_prop,
    renderCountdownOverride: render_countdown_override,
    snapToKeyframes: snap_to_keyframes = false,
    style,
    uiVisible: ui_visible = true,
  } = props

  //Declare local instance variables
  let anchor_cont_year_ref = useRef<number>(0)
  let anchor_pos_ref = useRef<number>(0)
  let anchor_wall_ref = useRef<number>(0)
  let anim_frame_ref = useRef<number | null>(null)
  let compiled_schedule: CompiledScheduleSegment[]
  let compiled_schedule_ref = useRef<CompiledScheduleSegment[]>([])
  let compiled_schedule_sig: string
  let current_year_ref = useRef<number>(current_year)
  let custom_speed_inc: CustomSpeedIncrement
  let custom_speed_inc_ref = useRef<CustomSpeedIncrement>(DEFAULT_CUSTOM_SPEED_INCREMENT)
  let date_obj: { day: number; month: number; year: number }
  let effective_max_year: number
  let effective_max_year_ref = useRef<number>(2026)
  let format_string: (template: string, ...args: any[]) => string
  let formatted_date: string
  let gmt_day_key: string
  let handle_custom_field_blur: (arg0_field: keyof CustomSpeedIncrement) => void
  let handle_custom_field_change: (arg0_field: keyof CustomSpeedIncrement, arg1_val: string) => void
  let handle_jump_year: (arg0_year: number) => void
  let handle_select_exact_date: (arg0_date: UfDateObject) => void
  let handle_select_preset_speed: (arg0_speed: number) => void
  let handle_slider_change: (arg0_val: number[]) => void
  let handle_step_backward: () => void
  let handle_step_forward: () => void
  let handle_step_monthly: (arg0_direction: 1 | -1) => boolean
  let is_collapsed: boolean
  let is_date_picker_open: boolean
  let is_loading_ref = useRef<boolean>(is_loading)
  let is_looping: boolean
  let is_looping_ref = useRef<boolean>(false)
  let is_scheduler_open: boolean
  let is_settings_open: boolean
  let keyframe_svg_path: string
  let keyframes_ref = useRef<number[]>(available_keyframes)
  let last_emitted_year_ref = useRef<number>(current_year)
  let last_snap_time_ref = useRef<number>(0)
  let last_tick_ref = useRef<number>(performance.now())
  let legend_bottom_clearance: number
  let load_duration_estimate_ref = useRef<number>(1.8)
  let load_start_time_ref = useRef<number>(0)
  let loading_pct: number
  let loading_time_remaining: number
  let loading_visible: boolean
  let localisation: ReturnType<typeof useLocalisation>
  let min_year_ref = useRef<number>(min_year)
  let on_change_year_ref = useRef(on_change_year)
  let on_toggle_play_ref = useRef(on_toggle_play)
  let playback_scheduler: PlaybackSchedulerConfig
  let playback_speed_mode: PlaybackSpeedMode
  let sched_elapsed_anchor_ref = useRef<number>(0)
  let scheduler_enabled_ref = useRef<boolean>(false)
  let set_gmt_day_key: React.Dispatch<React.SetStateAction<string>>
  let set_is_collapsed: React.Dispatch<React.SetStateAction<boolean>>
  let set_is_date_picker_open: React.Dispatch<React.SetStateAction<boolean>>
  let set_is_looping: React.Dispatch<React.SetStateAction<boolean>>
  let set_is_scheduler_open: React.Dispatch<React.SetStateAction<boolean>>
  let set_is_settings_open: React.Dispatch<React.SetStateAction<boolean>>
  let set_legend_bottom_clearance: React.Dispatch<React.SetStateAction<number>>
  let set_loading_pct: React.Dispatch<React.SetStateAction<number>>
  let set_loading_time_remaining: React.Dispatch<React.SetStateAction<number>>
  let set_loading_visible: React.Dispatch<React.SetStateAction<boolean>>
  let settings_popover_ref = useRef<HTMLDivElement | null>(null)
  let slider_normalised_val: number
  let snap_ref = useRef<boolean>(snap_to_keyframes)
  let speed_mode_ref = useRef<PlaybackSpeedMode>('preset')
  let sync_wait_start_ref = useRef<number>(0)
  let t: ReturnType<typeof useLocalisation>['t']
  let timeline_milestones: TimelineMilestone[]
  let today_gmt_year: number

  //Function body
  localisation = useLocalisation()
  format_string = localisation.formatString
  t = localisation.t
  let [internal_custom_inc, set_internal_custom_inc] = useState<CustomSpeedIncrement>(DEFAULT_CUSTOM_SPEED_INCREMENT)
  let [internal_overlay_date, set_internal_overlay_date] = useState<OverlayDateConfig>(DEFAULT_OVERLAY_DATE_CONFIG)
  let [internal_scheduler, set_internal_scheduler] = useState<PlaybackSchedulerConfig>(DEFAULT_PLAYBACK_SCHEDULER_CONFIG)
  let [internal_scheduler_open, set_internal_scheduler_open] = useState<boolean>(false)
  let [internal_speed_mode, set_internal_speed_mode] = useState<PlaybackSpeedMode>('preset')
  let [sched_live_state, set_sched_live_state] = useState<{
    activeItemId: string | null
    countdownRemainingSec: number | null
    countdownTotalSec: number
  }>({
    activeItemId: null,
    countdownRemainingSec: null,
    countdownTotalSec: 0,
  })
  let last_sched_ui_ref = useRef<{ activeItemId: string | null; remainingBucket: number | null }>({
    activeItemId: null,
    remainingBucket: null,
  })
  custom_speed_inc = custom_speed_increment_prop || internal_custom_inc
  let overlay_date_config = overlay_date_config_prop || internal_overlay_date
  let set_overlay_date_config = on_change_overlay_date_config || set_internal_overlay_date
  playback_scheduler = playback_scheduler_prop || internal_scheduler
  playback_speed_mode = playback_speed_mode_prop || internal_speed_mode
  let set_custom_inc = on_change_custom_speed_increment || set_internal_custom_inc
  let set_playback_scheduler = on_change_playback_scheduler || set_internal_scheduler
  let set_speed_mode = on_change_playback_speed_mode || set_internal_speed_mode
  is_scheduler_open = (is_scheduler_open_prop !== undefined) ? is_scheduler_open_prop : internal_scheduler_open
  set_is_scheduler_open = on_toggle_scheduler_open || set_internal_scheduler_open
  let [custom_days_str, set_custom_days_str] = useState<string>(String(custom_speed_inc.days))
  let [custom_months_str, set_custom_months_str] = useState<string>(String(custom_speed_inc.months))
  let [custom_years_str, set_custom_years_str] = useState<string>(String(custom_speed_inc.years))
  ;[gmt_day_key, set_gmt_day_key] = useState<string>(() => UfDate.getCurrentGmtDayKey())
  let [internal_is_collapsed, set_internal_is_collapsed] = useState(false)
  is_collapsed = (is_collapsed_prop !== undefined) ? is_collapsed_prop : internal_is_collapsed
  set_is_collapsed = on_toggle_collapsed || set_internal_is_collapsed
  ;[is_date_picker_open, set_is_date_picker_open] = useState(false)
  let [internal_is_looping, set_internal_is_looping] = useState(false)
  is_looping = (is_looping_prop !== undefined) ? is_looping_prop : internal_is_looping
  set_is_looping = on_toggle_loop || set_internal_is_looping
  ;[is_settings_open, set_is_settings_open] = useState(false)
  ;[legend_bottom_clearance, set_legend_bottom_clearance] = useState(0)
  ;[loading_pct, set_loading_pct] = useState(0)
  ;[loading_time_remaining, set_loading_time_remaining] = useState(1.8)
  ;[loading_visible, set_loading_visible] = useState(false)
  let timeline_surface = useUiSurfaceZ('timeline', 30, {
    isOpen: Boolean((is_date_picker_open || is_settings_open) && !is_mobile),
  })

  compiled_schedule = useMemo(
    () => compilePlaybackSchedule(playback_scheduler.items),
    [playback_scheduler.items]
  )
  compiled_schedule_sig = useMemo(
    () => compiled_schedule.map((arg0_s) => `${arg0_s.id}:${arg0_s.kind}:${arg0_s.durationSec.toFixed(3)}:${arg0_s.showCountdown ? 1 : 0}:${arg0_s.startCont.toFixed(4)}:${arg0_s.endCont.toFixed(4)}:${arg0_s.yps.toFixed(6)}`).join('|'),
    [compiled_schedule]
  )
  compiled_schedule_ref.current = compiled_schedule
  current_year_ref.current = current_year
  custom_speed_inc_ref.current = custom_speed_inc
  is_loading_ref.current = is_loading
  is_looping_ref.current = is_looping
  keyframes_ref.current = available_keyframes
  min_year_ref.current = min_year
  on_change_year_ref.current = on_change_year
  on_toggle_play_ref.current = on_toggle_play
  scheduler_enabled_ref.current = Boolean(playback_scheduler.enabled)
  snap_ref.current = snap_to_keyframes
  speed_mode_ref.current = playback_speed_mode

  let handle_toggle_play = useCallback(() => {
    if (!is_playing && playback_scheduler.enabled && compiled_schedule.length > 0) {
      let jump_year = resolveSchedulerStartJumpYear(current_year_ref.current, compiled_schedule)
      if (jump_year !== null) {
        current_year_ref.current = jump_year
        last_emitted_year_ref.current = jump_year
        on_change_year(jump_year)
      }
    }
    on_toggle_play()
  }, [compiled_schedule, is_playing, on_change_year, on_toggle_play, playback_scheduler.enabled])

  //Dynamic loading progress tracking and estimation
  useEffect(() => {
    let fade_timeout: NodeJS.Timeout | null = null
    let interval: NodeJS.Timeout | null = null

    if (is_loading) {
      set_loading_visible(true)
      load_start_time_ref.current = performance.now()
      set_loading_pct(12)
      set_loading_time_remaining(Math.max(0.2, Math.round(load_duration_estimate_ref.current*10)/10))

      interval = setInterval(() => {
        let elapsed_sec = (performance.now() - load_start_time_ref.current)/1000
        let est_total = Math.max(0.8, load_duration_estimate_ref.current)
        let pct = Math.min(96, Math.round((1 - Math.exp(-elapsed_sec/(est_total*0.7)))*100))
        let rem = Math.max(0.1, Math.round((est_total - elapsed_sec)*10)/10)

        set_loading_pct(Math.max(12, pct))
        set_loading_time_remaining(rem)
      }, 80)
    } else if (load_start_time_ref.current > 0) {
      let actual_sec = (performance.now() - load_start_time_ref.current)/1000
      if (actual_sec > 0.2)
        load_duration_estimate_ref.current = Math.min(6.0, Math.max(0.8, load_duration_estimate_ref.current*0.7 + actual_sec*0.3))

      set_loading_pct(100)
      set_loading_time_remaining(0)

      fade_timeout = setTimeout(() => {
        set_loading_visible(false)
        load_start_time_ref.current = 0
      }, 250)
    }

    return () => {
      if (interval)
        clearInterval(interval)
      if (fade_timeout)
        clearTimeout(fade_timeout)
    }
  }, [is_loading])

  //Desktop Spacebar play/pause shortcut (works when docked, undocked in Overlay Date, and during Hide UI)
  useEffect(() => {
    if (is_mobile || is_headless_export || is_timelapse_exporting)
      return

    let handle_space_keydown = function (arg0_e: KeyboardEvent) {
      if (arg0_e.code !== 'Space' && arg0_e.key !== ' ')
        return
      if (arg0_e.ctrlKey || arg0_e.metaKey || arg0_e.altKey || arg0_e.repeat)
        return

      let active_el = document.activeElement as HTMLElement | null
      if (active_el) {
        let tag = active_el.tagName
        if (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          tag === 'BUTTON' ||
          tag === 'A' ||
          active_el.isContentEditable ||
          active_el.getAttribute('role') === 'textbox' ||
          active_el.getAttribute('role') === 'combobox' ||
          active_el.getAttribute('role') === 'slider'
        )
          return
      }

      arg0_e.preventDefault()
      handle_toggle_play()
    }

    window.addEventListener('keydown', handle_space_keydown, true)
    return () => {
      window.removeEventListener('keydown', handle_space_keydown, true)
    }
  }, [handle_toggle_play, is_headless_export, is_mobile, is_timelapse_exporting])

  //Close settings pop-out on click outside
  useEffect(() => {
    if (!is_settings_open)
      return

    let handle_click_outside = function (arg0_e: MouseEvent) {
      if (
        settings_popover_ref.current &&
        !settings_popover_ref.current.contains(arg0_e.target as Node)
      ) {
        set_is_settings_open(false)
      }
    }

    document.addEventListener('mousedown', handle_click_outside)
    return () => {
      document.removeEventListener('mousedown', handle_click_outside)
    }
  }, [is_settings_open])

  //Refresh timeline upper cap automatically when GMT+0 date rolls over midnight
  useEffect(() => {
    let now = new Date()
    let next_utc_midnight_ms = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)
    let delay_ms = Math.max(1000, next_utc_midnight_ms - now.getTime() + 1000)
    let midnight_timer = setTimeout(() => {
      set_gmt_day_key(UfDate.getCurrentGmtDayKey())
    }, delay_ms)

    return () => {
      clearTimeout(midnight_timer)
    }
  }, [gmt_day_key])

  timeline_milestones = useMemo(() => {
    return UfDate.getTimelineMilestones(new Date(`${gmt_day_key}T00:00:00Z`))
  }, [gmt_day_key])
  today_gmt_year = timeline_milestones[timeline_milestones.length - 1].year
  effective_max_year = Math.max(today_gmt_year, raw_max_year !== undefined ? raw_max_year : today_gmt_year)
  effective_max_year_ref.current = effective_max_year

  date_obj = useMemo(() => {
    return UfDate.fromFractionalYear(current_year)
  }, [current_year])

  formatted_date = useMemo(() => {
    return UfDate.formatDate(date_obj)
  }, [date_obj])

  slider_normalised_val = useMemo(() => {
    return Math.round(UfDate.yearToTimelinePosition(current_year, timeline_milestones)*100000)
  }, [current_year, timeline_milestones])

  keyframe_svg_path = useMemo(() => {
    let last_bucket = -1
    let parts: string[] = []
    for (let i = 0; i < available_keyframes.length; i++) {
      let yr = available_keyframes[i]
      if (yr >= min_year && yr <= effective_max_year) {
        let x_pos = UfDate.yearToTimelinePosition(yr, timeline_milestones)*1000
        let bucket = Math.round(x_pos*2)
        if (bucket !== last_bucket) {
          last_bucket = bucket
          parts.push(`M${(bucket/2).toFixed(1)} 0V8`)
        }
      }
    }
    return parts.join('')
  }, [available_keyframes, effective_max_year, min_year, timeline_milestones])

  useEffect(() => {
    set_custom_days_str(String(custom_speed_inc.days))
    set_custom_months_str(String(custom_speed_inc.months))
    set_custom_years_str(String(custom_speed_inc.years))
  }, [custom_speed_inc.days, custom_speed_inc.months, custom_speed_inc.years])

  handle_custom_field_blur = function (arg0_field: keyof CustomSpeedIncrement) {
    if (arg0_field === 'days')
      set_custom_days_str(String(custom_speed_inc.days))
    else if (arg0_field === 'months')
      set_custom_months_str(String(custom_speed_inc.months))
    else
      set_custom_years_str(String(custom_speed_inc.years))
  }

  handle_custom_field_change = function (arg0_field: keyof CustomSpeedIncrement, arg1_val: string) {
    let field = arg0_field
    let val = arg1_val
    let max_limit = field === 'days' ? 36500 : (field === 'months' ? 12000 : 10000)

    if (field === 'days')
      set_custom_days_str(val)
    else if (field === 'months')
      set_custom_months_str(val)
    else
      set_custom_years_str(val)

    let parsed = val.trim() === '' ? 0 : Math.floor(Number(val))
    if (Number.isNaN(parsed) || parsed < 0)
      return

    let clamped = Math.max(0, Math.min(max_limit, parsed))
    let next_inc: CustomSpeedIncrement = {
      ...custom_speed_inc,
      [field]: clamped,
    }
    set_custom_inc(next_inc)
    let total_yps = computeCustomIncrementYearsPerSec(next_inc)
    set_speed_mode(total_yps > 0 ? 'custom' : 'preset')
  }

  handle_select_preset_speed = function (arg0_speed: number) {
    set_speed_mode('preset')
    if (on_change_playback_speed)
      on_change_playback_speed(arg0_speed)
  }

  handle_jump_year = useCallback(
    function (arg0_year: number) {
      let yr = Math.abs(arg0_year) < 0.001 ? 1 : arg0_year
      yr = Math.max(min_year, Math.min(effective_max_year, yr))
      if (Math.abs(yr) < 0.001)
        yr = 1
      on_change_year(yr)
    },
    [effective_max_year, min_year, on_change_year]
  )

  handle_select_exact_date = useCallback(
    function (arg0_date: UfDateObject) {
      let frac_year = UfDate.toFractionalYear(arg0_date)
      if (Math.abs(frac_year) < 0.001)
        frac_year = 1
      handle_jump_year(frac_year)
    },
    [handle_jump_year]
  )

  handle_step_monthly = useCallback((arg0_direction: 1 | -1): boolean => {
    if (!monthly_keyframe_context)
      return false

    let step = computeMonthlyKeyframeStep({
      availableKeyframes: available_keyframes,
      currentYear: current_year,
      direction: arg0_direction,
      maxYear: effective_max_year,
      minYear: min_year,
      monthKeys: monthly_keyframe_context.monthKeys,
      selectedMonthKey: monthly_keyframe_context.activeMonthKey,
    })
    if (step) {
      if (on_step_monthly_keyframe)
        on_step_monthly_keyframe(step.year, step.monthKey)
      else
        handle_jump_year(step.year)
    }

    //Return statement
    return true
  }, [
    available_keyframes,
    current_year,
    effective_max_year,
    handle_jump_year,
    min_year,
    monthly_keyframe_context,
    on_step_monthly_keyframe,
  ])

  handle_step_backward = useCallback(() => {
    if (handle_step_monthly(-1))
      return
    if (available_keyframes.length > 0) {
      let prev_candidates = available_keyframes
        .map((arg0_y) => (arg0_y === 0 ? 1 : arg0_y))
        .filter((arg0_y) => arg0_y < current_year - 0.05)
      if (prev_candidates.length > 0) {
        let prev = prev_candidates[prev_candidates.length - 1]
        handle_jump_year(prev)
        return
      }
    }
    let step_yr = current_year - 1
    if (Math.abs(step_yr) < 0.001)
      step_yr = -1
    handle_jump_year(step_yr)
  }, [available_keyframes, current_year, handle_jump_year, handle_step_monthly])

  handle_step_forward = useCallback(() => {
    if (handle_step_monthly(1))
      return
    if (available_keyframes.length > 0) {
      let next_candidates = available_keyframes
        .map((arg0_y) => (arg0_y === 0 ? 1 : arg0_y))
        .filter((arg0_y) => arg0_y > current_year + 0.05)
      if (next_candidates.length > 0) {
        let next = next_candidates[0]
        handle_jump_year(next)
        return
      }
    }
    let step_yr = current_year + 1
    if (Math.abs(step_yr) < 0.001)
      step_yr = 1
    handle_jump_year(step_yr)
  }, [available_keyframes, current_year, handle_jump_year, handle_step_monthly])

  handle_slider_change = useCallback(
    function (arg0_val: number[]) {
      let norm_val = Math.max(0, Math.min(100000, arg0_val[0]))/100000
      let mapped_year = UfDate.timelinePositionToYear(norm_val, timeline_milestones)
      if (Math.abs(mapped_year) < 0.001)
        mapped_year = 1

      if (snap_to_keyframes && available_keyframes.length > 0) {
        let closest = available_keyframes[0] === 0 ? 1 : available_keyframes[0]
        let min_dist = Math.abs(mapped_year - closest)
        for (let i = 1; i < available_keyframes.length; i++) {
          let candidate = available_keyframes[i] === 0 ? 1 : available_keyframes[i]
          let dist = Math.abs(mapped_year - candidate)
          if (dist < min_dist) {
            min_dist = dist
            closest = candidate
          }
        }
        if (Math.abs(closest) < 0.001)
          closest = 1
        on_change_year(closest)
      } else {
        on_change_year(mapped_year)
      }
    },
    [available_keyframes, on_change_year, snap_to_keyframes, timeline_milestones]
  )

  //Animation playback loop: wall-clock anchored and decoupled from React state closure to eliminate drift and race conditions
  useLayoutEffect(() => {
    if (!is_playing || is_render_driver) {
      if (anim_frame_ref.current)
        cancelAnimationFrame(anim_frame_ref.current)
      return
    }

    let reanchor = function (arg0_now_ms: number, arg1_sync_snap: boolean = false) {
      anchor_wall_ref.current = arg0_now_ms
      anchor_pos_ref.current = UfDate.yearToTimelinePosition(current_year_ref.current)
      anchor_cont_year_ref.current = toContinuousTimelineYear(current_year_ref.current)
      last_emitted_year_ref.current = current_year_ref.current
      last_tick_ref.current = arg0_now_ms
      if (arg1_sync_snap)
        last_snap_time_ref.current = arg0_now_ms
    }
    let emitYear = function (arg0_year: number) {
      current_year_ref.current = arg0_year
      last_emitted_year_ref.current = arg0_year
      on_change_year_ref.current(arg0_year)
    }

    if (scheduler_enabled_ref.current && compiled_schedule_ref.current.length > 0) {
      let init_sched = resolveScheduleInitialElapsedSec(current_year_ref.current, compiled_schedule_ref.current)
      sched_elapsed_anchor_ref.current = init_sched.initialElapsedSec
      if (init_sched.jumpYear !== null)
        emitYear(init_sched.jumpYear)
    } else {
      sched_elapsed_anchor_ref.current = 0
    }

    reanchor(performance.now(), true)
    sync_wait_start_ref.current = 0

    let tick = function () {
      let now_ms = performance.now()

      if (is_loading_ref.current) {
        sync_wait_start_ref.current = 0
        reanchor(now_ms, true)
        anim_frame_ref.current = requestAnimationFrame(tick)
        return
      }

      if (frame_sync_pending_ref?.current) {
        if (sync_wait_start_ref.current === 0)
          sync_wait_start_ref.current = now_ms
        if ((now_ms - sync_wait_start_ref.current) < 12000) {
          reanchor(now_ms, true)
          anim_frame_ref.current = requestAnimationFrame(tick)
          return
        }
      }
      sync_wait_start_ref.current = 0

      //Protect against background-tab suspension teleports without losing normal frame-drop catch-up
      let raw_step_ms = now_ms - last_tick_ref.current
      if (raw_step_ms > 1000)
        anchor_wall_ref.current += raw_step_ms - 16.67
      last_tick_ref.current = now_ms

      //Re-anchor smoothly if the user manually scrubbed or jumped to a new date while playing
      if (Math.abs(current_year_ref.current - last_emitted_year_ref.current) > 1e-4) {
        reanchor(now_ms)
        if (scheduler_enabled_ref.current && compiled_schedule_ref.current.length > 0)
          sched_elapsed_anchor_ref.current = resolveScheduleInitialElapsedSec(current_year_ref.current, compiled_schedule_ref.current).initialElapsedSec
      }

      let custom_yps = (speed_mode_ref.current === 'custom')
        ? computeCustomIncrementYearsPerSec(custom_speed_inc_ref.current)
        : 0

      let use_scheduler = scheduler_enabled_ref.current && compiled_schedule_ref.current.length > 0

      if (use_scheduler) {
        let elapsed_sec = Math.max(0, (now_ms - anchor_wall_ref.current)/1000)
        let sched_res = evaluateScheduleAtElapsedSec(
          sched_elapsed_anchor_ref.current + elapsed_sec,
          compiled_schedule_ref.current,
          is_looping_ref.current
        )
        let has_intervals = compiled_schedule_ref.current.some((arg0_s) => arg0_s.kind === 'interval')
        let target_yr = has_intervals
          ? Math.max(
              min_year_ref.current,
              Math.min(effective_max_year_ref.current, fromContinuousTimelineYear(sched_res.nextCont))
            )
          : current_year_ref.current
        if (sched_res.looped) {
          sched_elapsed_anchor_ref.current = sched_res.wrappedElapsedSec
          anchor_wall_ref.current = now_ms
        }
        let rem_bucket = sched_res.countdownRemainingSec !== null
          ? Math.round(sched_res.countdownRemainingSec*30)
          : null
        if (
          last_sched_ui_ref.current.activeItemId !== sched_res.activeItemId ||
          last_sched_ui_ref.current.remainingBucket !== rem_bucket
        ) {
          last_sched_ui_ref.current = {
            activeItemId: sched_res.activeItemId,
            remainingBucket: rem_bucket,
          }
          set_sched_live_state({
            activeItemId: sched_res.activeItemId,
            countdownRemainingSec: sched_res.countdownRemainingSec,
            countdownTotalSec: sched_res.countdownTotalSec,
          })
        }
        if (Math.abs(target_yr - last_emitted_year_ref.current) > 1e-7)
          emitYear(target_yr)
        if (sched_res.finished) {
          last_sched_ui_ref.current = { activeItemId: null, remainingBucket: null }
          set_sched_live_state({ activeItemId: null, countdownRemainingSec: null, countdownTotalSec: 0 })
          on_toggle_play_ref.current()
          return
        }
      } else if (snap_ref.current && keyframes_ref.current.length > 0) {
        let snap_mult = (speed_mode_ref.current === 'custom' && custom_yps > 0)
          ? Math.max(0.1, Math.min(10, custom_yps))
          : playback_speed
        let snap_interval = Math.max(100, 400/snap_mult)
        if (now_ms - last_snap_time_ref.current >= snap_interval) {
          last_snap_time_ref.current = now_ms
          let curr = current_year_ref.current
          let kfs = keyframes_ref.current
          let next_candidates = kfs.filter((arg0_y) => arg0_y > curr + 0.05)
          if (next_candidates.length > 0) {
            emitYear(next_candidates[0])
          } else if (is_looping_ref.current) {
            emitYear(kfs[0])
          } else {
            emitYear(kfs[kfs.length - 1])
            on_toggle_play_ref.current()
            return
          }
        }
      } else if (speed_mode_ref.current === 'custom' && custom_yps > 0) {
        let elapsed_sec = Math.max(0, (now_ms - anchor_wall_ref.current)/1000)
        let next_cont = anchor_cont_year_ref.current + elapsed_sec*custom_yps
        let max_cont = toContinuousTimelineYear(effective_max_year_ref.current)
        let min_cont = toContinuousTimelineYear(min_year_ref.current)
        if (next_cont >= max_cont) {
          if (is_looping_ref.current) {
            let span_cont = Math.max(1e-6, max_cont - min_cont)
            let wrapped = min_cont + ((next_cont - min_cont)%span_cont)
            anchor_cont_year_ref.current = wrapped
            anchor_wall_ref.current = now_ms
            emitYear(fromContinuousTimelineYear(wrapped))
          } else {
            emitYear(effective_max_year_ref.current)
            on_toggle_play_ref.current()
            return
          }
        } else {
          emitYear(fromContinuousTimelineYear(next_cont))
        }
      } else {
        let elapsed_sec = Math.max(0, (now_ms - anchor_wall_ref.current)/1000)
        let next_pos = anchor_pos_ref.current + elapsed_sec*(1/25)*playback_speed
        if (next_pos >= 0.999) {
          if (is_looping_ref.current) {
            next_pos = next_pos % 1
            anchor_pos_ref.current = next_pos
            anchor_wall_ref.current = now_ms
            emitYear(UfDate.timelinePositionToYear(next_pos))
          } else {
            emitYear(UfDate.timelinePositionToYear(1))
            on_toggle_play_ref.current()
            return
          }
        } else {
          emitYear(UfDate.timelinePositionToYear(next_pos))
        }
      }

      anim_frame_ref.current = requestAnimationFrame(tick)
    }

    anim_frame_ref.current = requestAnimationFrame(tick)

    return () => {
      if (anim_frame_ref.current)
        cancelAnimationFrame(anim_frame_ref.current)
    }
  }, [compiled_schedule_sig, custom_speed_inc.days, custom_speed_inc.months, custom_speed_inc.years, is_playing, is_render_driver, playback_scheduler.enabled, playback_speed, playback_speed_mode])

  //Track bottom clearance above legend card when docked at bottom on mobile
  useEffect(() => {
    if (!is_mobile) {
      set_legend_bottom_clearance((arg0_prev) => (arg0_prev === 0 ? 0 : 0))
      return
    }
    let last_el: HTMLElement | null = null
    let raf_id = 0
    let update = () => {
      let el = document.getElementById('dataview-legend-card-container')
      if (el) {
        let rect = el.getBoundingClientRect()
        let vp_h = getAppViewportSize().height
        if (rect.height > 0 && rect.top > vp_h/2) {
          let next = Math.max(0, vp_h - rect.top) + 8
          set_legend_bottom_clearance((arg0_prev) => (Math.abs(arg0_prev - next) > 1 ? next : arg0_prev))
          return
        }
      }
      set_legend_bottom_clearance((arg0_prev) => (arg0_prev === 0 ? 0 : 0))
    }
    let schedule = () => {
      if (!raf_id)
        raf_id = requestAnimationFrame(() => { raf_id = 0; update() })
    }
    update()
    window.addEventListener('resize', schedule)
    let ro = new ResizeObserver(schedule)
    let mo = new MutationObserver(() => {
      let el = document.getElementById('dataview-legend-card-container')
      if (el !== last_el) { last_el = el; if (el) ro.observe(el); schedule() }
    })
    last_el = document.getElementById('dataview-legend-card-container')
    if (last_el)
      ro.observe(last_el)
    if (typeof document !== 'undefined' && document.body)
      mo.observe(document.body, { childList: true, subtree: true })
    return () => {
      if (raf_id)
        cancelAnimationFrame(raf_id)
      mo.disconnect()
      ro.disconnect()
      window.removeEventListener('resize', schedule)
    }
  }, [is_mobile])

  let render_playback_toolbar_buttons = function (arg0_mobile: boolean) {
    return (
      <>
        {/* Play/Pause Button */}
        <button
          id={arg0_mobile ? undefined : 'dataview-timeline-play-btn'}
          type="button"
          onClick={(arg0_e) => {
            arg0_e.currentTarget.blur()
            handle_toggle_play()
          }}
          className="h-7 w-7 flex items-center justify-center bg-primary text-primary-foreground hover:bg-primary/90 transition-colors shadow-sm cursor-pointer shrink-0"
          title={is_playing ? t.timeline.pause : t.timeline.play}
        >
          <Icon name={is_playing ? 'pause' : 'play_arrow'} />
        </button>

        {/* Step Backward */}
        <button
          type="button"
          onClick={handle_step_backward}
          className="h-7 w-7 flex items-center justify-center bg-muted/60 hover:bg-muted text-foreground border border-border transition-colors cursor-pointer shrink-0"
          title={t.timeline.stepBackward}
        >
          <Icon name="skip_previous" />
        </button>

        {/* Step Forward */}
        <button
          type="button"
          onClick={handle_step_forward}
          className="h-7 w-7 flex items-center justify-center bg-muted/60 hover:bg-muted text-foreground border border-border transition-colors cursor-pointer shrink-0"
          title={t.timeline.stepForward}
        >
          <Icon name="skip_next" />
        </button>

        {/* Settings Pop-out Toggle */}
        <div className={arg0_mobile ? 'shrink-0' : 'relative'} ref={settings_popover_ref}>
          <button
            type="button"
            onClick={() => set_is_settings_open((arg0_prev) => !arg0_prev)}
            className={`h-7 w-7 flex items-center justify-center border transition-colors cursor-pointer shrink-0 ${
              is_settings_open
                ? 'bg-primary text-primary-foreground border-primary'
                : 'bg-muted/60 hover:bg-muted text-foreground border-border'
            }`}
            title={t.timeline.settings}
          >
            <Icon name="update" className="text-sm" />
          </button>

          {is_settings_open && (
            <TimelineSettingsPopover
              availableKeyframes={available_keyframes}
              currentYear={current_year}
              customDaysStr={custom_days_str}
              customMonthsStr={custom_months_str}
              customSpeedInc={custom_speed_inc}
              customYearsStr={custom_years_str}
              isLooping={is_looping}
              isMobile={arg0_mobile}
              onBlurCustomField={handle_custom_field_blur}
              onChangeCustomField={handle_custom_field_change}
              onClose={() => set_is_settings_open(false)}
              onOpenScheduler={() => {
                set_is_scheduler_open(true)
              }}
              onSelectPresetSpeed={handle_select_preset_speed}
              onToggleLoop={() => set_is_looping((arg0_prev) => !arg0_prev)}
              onToggleSnapToKeyframes={on_toggle_snap_to_keyframes}
              playbackSpeed={playback_speed}
              playbackSpeedMode={playback_speed_mode}
              schedulerItemCount={playback_scheduler.items.length}
              snapToKeyframes={snap_to_keyframes}
              timelineMilestones={timeline_milestones}
            />
          )}
        </div>
      </>
    )
  }

  let render_date_picker_badge = function (arg0_full_width: boolean) {
    return (
      <>
        <button
          type="button"
          onClick={() => set_is_date_picker_open((arg0_prev) => !arg0_prev)}
          className={`${arg0_full_width ? 'w-full justify-center ' : ''}flex items-center gap-2 bg-background/90 hover:bg-background border px-4 py-1 shadow-inner pointer-events-auto cursor-pointer transition-colors group ${
            is_date_picker_open ? 'border-primary ring-1 ring-primary/40' : 'border-border hover:border-primary/50'
          }`}
          title={t.timeline.selectExactDate}
        >
          <Icon name="event" className="text-primary text-sm group-hover:scale-105 transition-transform" />
          <span className="text-sm font-bold tracking-tight text-foreground font-mono">
            {formatted_date}
          </span>
          <Icon
            name={is_date_picker_open ? 'expand_less' : 'expand_more'}
            className="text-muted-foreground text-xs group-hover:text-primary transition-colors ml-0.5"
          />
        </button>
        <HistoricalDatePicker
          currentYear={current_year}
          isOpen={is_date_picker_open}
          maxYear={effective_max_year}
          minYear={min_year}
          onClose={() => set_is_date_picker_open(false)}
          onSelectDate={handle_select_exact_date}
        />
      </>
    )
  }

  let is_date_overlay_disabled = !is_headless_export && !is_render_driver && (is_mobile || isMobileDesktopMode())

  let render_right_controls = function (arg0_show_close: boolean) {
    let od_t = (t.timeline as any)?.overlayDate || {}
    return (
      <div className="flex items-center gap-1 shrink-0">
        {!is_date_overlay_disabled && (
          <button
            id="dataview-timeline-undock-btn"
            type="button"
            onClick={(arg0_e) => {
              arg0_e.currentTarget.blur()
              set_is_collapsed(true)
            }}
            className="h-7 w-7 flex items-center justify-center text-muted-foreground hover:text-foreground cursor-pointer"
            title={od_t.undockToOverlay || 'Undock to Overlay Date'}
            aria-label={od_t.undockToOverlay || 'Undock to Overlay Date'}
          >
            <Icon name="open_in_new" size={16} />
          </button>
        )}
        {arg0_show_close && on_close && (
          <button
            type="button"
            onClick={on_close}
            className="h-7 w-7 flex items-center justify-center text-muted-foreground hover:text-foreground cursor-pointer touch-manipulation"
            title={t.timeline.closeTimeline}
            aria-label={t.timeline.closeTimeline}
          >
            <Icon name="close" size="1.1rem" />
          </button>
        )}
      </div>
    )
  }

  let effective_active_sched_id = is_playing ? sched_live_state.activeItemId : null
  let effective_countdown_rem = is_render_driver
    ? (render_countdown_override ? render_countdown_override.remainingSec : null)
    : (is_playing ? sched_live_state.countdownRemainingSec : null)
  let effective_countdown_total = is_render_driver
    ? (render_countdown_override ? render_countdown_override.totalSec : 0)
    : (is_playing ? sched_live_state.countdownTotalSec : 0)

  let container_style: React.CSSProperties = {
    ...(is_mobile
      ? { left: '8px', right: '8px', width: 'calc(100vw - 16px)' }
      : { left: 0, marginLeft: 'auto', marginRight: 'auto', right: 0, width: 'min(1100px, calc(100vw - 64px))' }),
    ...style,
    bottom: `${Math.max(12, legend_bottom_clearance)}px`,
  }

  let shared_overlays = (
    <>
      {/* Draggable Playback Scheduler Window (portalled to document.body, no popout pulse) */}
      <PlaybackSchedulerWindow
        activeItemId={effective_active_sched_id}
        currentYear={current_year}
        isOpen={is_scheduler_open}
        maxYear={effective_max_year}
        onChangeConfig={set_playback_scheduler}
        onClose={() => set_is_scheduler_open(false)}
        schedulerConfig={playback_scheduler}
      />

      {/* On-Screen Countdown Overlay for Playback Scheduler Delay Blocks */}
      <PlaybackCountdownOverlay
        remainingSec={effective_countdown_rem}
        totalSec={effective_countdown_total}
      />
    </>
  )

  //Return statement
  if (is_collapsed && !is_date_overlay_disabled) {
    return (
      <>
        <OverlayDatePanel
          config={overlay_date_config}
          currentYear={current_year}
          isHeadlessExport={is_headless_export}
          isLightMode={is_light_mode}
          isPlaying={is_playing}
          isTimelapseExporting={is_timelapse_exporting}
          onRedock={() => set_is_collapsed(false)}
          overlayGraphConfig={overlay_graph_config_prop}
          setConfig={set_overlay_date_config}
          setOverlayGraphConfig={on_change_overlay_graph_config}
        />
        {shared_overlays}
      </>
    )
  }

  if (!ui_visible && !is_timelapse_exporting && !is_headless_export)
    return shared_overlays

  return (
    <div
      id="dataview-timelinebar-container"
      onMouseDownCapture={is_mobile ? undefined : timeline_surface.bringToFront}
      onPointerDownCapture={is_mobile ? undefined : timeline_surface.bringToFront}
      style={{
        ...container_style,
        zIndex: is_mobile ? 30 : timeline_surface.zIndex,
      }}
      className={`${is_mobile ? 'fixed' : 'absolute'} pointer-events-auto select-none font-sans`}
    >
      <div className="relative bg-card/95 backdrop-blur-md border border-border shadow-2xl p-2.5 transition-all">
        {/* Top Header Row: Date Badge, Controls, & Settings */}
        {is_mobile ? (
          <div className="flex flex-col gap-2 pb-2 border-b border-border/60">
            {/* Row 1: Play/Timelapse controls on the left, Chevron & Close on the right */}
            <div className="flex items-center justify-between w-full">
              <div className="flex items-center gap-1.5 min-w-0">
                {render_playback_toolbar_buttons(true)}

                {/* Loading Indicator */}
                {loading_visible && (
                  <div className="flex items-center gap-1.5 px-2 py-0.5 bg-primary/15 border border-primary/40 text-primary text-[10px] font-mono shadow-xs truncate shrink min-w-0">
                    <Icon name="sync" className={`text-xs ${is_loading ? 'animate-spin' : ''}`} />
                    <span>{loading_pct >= 100 ? t.timeline.rasterReady : `${loading_pct}%`}</span>
                  </div>
                )}
              </div>

              {/* Right Controls: Chevron and Close */}
              {render_right_controls(true)}
            </div>

            {/* Row 2: Date Picker full-width underneath */}
            <div className="relative flex items-center justify-center w-full">
              {render_date_picker_badge(true)}
            </div>
          </div>
        ) : (
          <div className="relative flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 pb-2 border-b border-border/60 min-h-[36px]">
            <div className="flex items-center gap-2">
              {render_playback_toolbar_buttons(false)}

              {/* Loading Indicator with Percentage and Estimated Remaining Time */}
              {loading_visible && (
                <div className="flex items-center gap-2 px-2.5 py-0.5 bg-primary/15 border border-primary/40 text-primary text-[11px] font-mono shadow-xs transition-opacity duration-200">
                  <Icon name="sync" className={`text-xs ${is_loading ? 'animate-spin' : ''}`} />
                  <span>
                    {loading_pct >= 100 ? t.timeline.rasterReady : format_string(t.timeline.loadingRaster, loading_pct, loading_time_remaining.toFixed(1))}
                  </span>
                  <div className="w-14 h-1.5 bg-primary/20 border border-primary/30 overflow-hidden shrink-0">
                    <div
                      className="h-full bg-primary transition-all duration-100 ease-out"
                      style={{ width: `${loading_pct}%` }}
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Centre Date Badge with Interactive Historical Date Picker */}
            <div className="sm:absolute sm:left-1/2 sm:-translate-x-1/2 flex items-center justify-center">
              {render_date_picker_badge(false)}
            </div>

            {/* Right Controls: Collapse Toggle */}
            {render_right_controls(is_mobile)}
          </div>
        )}

        {/* Scrubber Track and Keyframe Ticks */}
        <div className="pt-2 px-1">
          <div className="relative flex items-center h-6">
            {/* Keyframe tick marks rendered in a single vector path to avoid thousands of DOM nodes */}
            <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 h-2 pointer-events-none z-0">
              {keyframe_svg_path && (
                <svg
                  viewBox="0 0 1000 8"
                  preserveAspectRatio="none"
                  className="w-full h-full text-primary/40 overflow-visible"
                  aria-hidden="true"
                >
                  <path d={keyframe_svg_path} stroke="currentColor" strokeWidth="1" vectorEffect="non-scaling-stroke" fill="none" />
                </svg>
              )}
            </div>

            {/* Logarithmic Range Slider */}
            <Slider
              min={0}
              max={100000}
              step={1}
              value={[slider_normalised_val]}
              onValueChange={handle_slider_change}
              className="w-full relative z-10 cursor-pointer"
            />
          </div>

          {/* Labels under slider track: positioned according to milestone percentages */}
          <div className="relative h-4 mt-1 text-[10px] text-muted-foreground font-mono">
            {timeline_milestones.map((arg0_m, arg0_idx) => {
              let align_class = arg0_idx === 0
                ? 'left-0 text-left'
                : arg0_idx === timeline_milestones.length - 1
                ? 'right-0 text-right'
                : '-translate-x-1/2 text-center'
              let display_label = arg0_m.isNow ? (t.timeline.now || 'Now') : arg0_m.label
              return (
                <span
                  key={arg0_m.isNow ? 'now' : arg0_m.label}
                  style={
                    arg0_idx > 0 && arg0_idx < timeline_milestones.length - 1
                      ? { left: `${arg0_m.pos*100}%` }
                      : undefined
                  }
                  className={`absolute top-0 cursor-pointer hover:text-foreground transition-colors ${align_class} ${
                    arg0_idx > 0 && arg0_idx < timeline_milestones.length - 1 ? 'hidden sm:inline-block' : ''
                  }`}
                  onClick={() => handle_jump_year(arg0_m.isNow ? UfDate.getCurrentGmtFractionalYear() : arg0_m.year)}
                  title={format_string(t.timeline.jumpToMilestone, display_label)}
                >
                  {display_label}
                </span>
              )
            })}
          </div>
        </div>
      </div>

      {shared_overlays}
    </div>
  )
})

export default TimelineBar
