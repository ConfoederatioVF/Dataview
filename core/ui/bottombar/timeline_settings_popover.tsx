import React, { useEffect, useRef, useState } from 'react'
import type { TimelineMilestone } from '@framework/utils/uf_date.ts'
import { Icon } from '@ui/components/icon'
import { NumberInput } from '@ui/components/number_input'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@ui/components/tooltip'
import { useLocalisation } from '@localisation'
import {
  MAX_PLAYBACK_SPEED,
  MIN_PLAYBACK_SPEED,
  buildSortedPlaybackSpeedOptions,
  computeCustomIncrementYearsPerSec,
  computeSegmentYearsPerSec,
  formatCustomSpeedBadge,
  formatEuropeanRateNumber,
  formatPlaybackSpeedLabel,
  formatYearsPerSecIncrement,
  normaliseCustomPlaybackSpeed,
  type CustomSpeedIncrement,
  type PlaybackSpeedMode,
} from './timeline_speed_utils'

export interface TimelineSettingsPopoverProps {
  availableKeyframes: number[]
  currentYear: number
  customDaysStr: string
  customMonthsStr: string
  customSpeedInc: CustomSpeedIncrement
  customYearsStr: string
  isLooping: boolean
  isMobile: boolean
  onBlurCustomField: (arg0_field: keyof CustomSpeedIncrement) => void
  onChangeCustomField: (arg0_field: keyof CustomSpeedIncrement, arg1_val: string) => void
  onClose: () => void
  onOpenScheduler?: () => void
  onSelectPresetSpeed: (arg0_speed: number) => void
  onToggleLoop: () => void
  onToggleSnapToKeyframes?: (arg0_snap: boolean) => void
  playbackSpeed: number
  playbackSpeedMode: PlaybackSpeedMode
  schedulerItemCount?: number
  snapToKeyframes: boolean
  timelineMilestones: TimelineMilestone[]
}

/**
 * Renders the Timeline Settings pop-out dialog containing playback speed presets with
 * dynamic increment tooltips, Day/Month/Year custom increment inputs, keyframe snapping,
 * and loop playback toggles.
 *
 * @param {TimelineSettingsPopoverProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let TimelineSettingsPopover: React.FC<TimelineSettingsPopoverProps> = function (arg0_props) {
  //Convert from parameters
  let props = arg0_props
  let {
    availableKeyframes: available_keyframes,
    currentYear: current_year,
    customDaysStr: custom_days_str,
    customMonthsStr: custom_months_str,
    customSpeedInc: custom_speed_inc,
    customYearsStr: custom_years_str,
    isLooping: is_looping,
    isMobile: is_mobile,
    onBlurCustomField: on_blur_custom_field,
    onChangeCustomField: on_change_custom_field,
    onClose: on_close,
    onOpenScheduler: on_open_scheduler,
    onSelectPresetSpeed: on_select_preset_speed,
    onToggleLoop: on_toggle_loop,
    onToggleSnapToKeyframes: on_toggle_snap_to_keyframes,
    playbackSpeed: playback_speed,
    playbackSpeedMode: playback_speed_mode,
    schedulerItemCount: scheduler_item_count = 0,
    snapToKeyframes: snap_to_keyframes,
    timelineMilestones: timeline_milestones,
  } = props

  //Declare local instance variables
  let active_speed_badge: string
  let custom_active: boolean
  let custom_fields: Array<{
    id: string
    key: keyof CustomSpeedIncrement
    label: string
    max: number
    value: string
  }>
  let dblclick_armed_speed_ref = useRef<number | null>(null)
  let double_click_hint: string
  let edit_settled_ref = useRef<boolean>(false)
  let [editing_speed_draft, set_editing_speed_draft] = useState<string>('')
  let editing_speed_draft_ref = useRef<string>('')
  let [editing_speed_target, set_editing_speed_target] = useState<number | null>(null)
  let editing_speed_target_ref = useRef<number | null>(null)
  let effective_editing_target: number | null
  let format_string: (arg0_template: string, ...arg1_args: any[]) => string
  let handle_begin_speed_edit: (arg0_speed: number) => void
  let handle_cancel_speed_edit: () => void
  let handle_commit_speed_edit: (arg0_raw_value: string) => void
  let is_compact_speed_row: boolean
  let localisation = useLocalisation()
  let normalised_speed = normaliseCustomPlaybackSpeed(playback_speed) ?? 1
  let on_select_preset_speed_ref = useRef(on_select_preset_speed)
  let playback_speed_ref = useRef<number>(normalised_speed)
  let popover_class: string
  let popover_style: React.CSSProperties
  let speed_input_ref = useRef<HTMLInputElement | null>(null)
  let speed_options = buildSortedPlaybackSpeedOptions(normalised_speed)
  let t: ReturnType<typeof useLocalisation>['t']

  //Function body
  format_string = localisation.formatString
  t = localisation.t
  custom_active = playback_speed_mode === 'custom' && computeCustomIncrementYearsPerSec(custom_speed_inc) > 0
  double_click_hint = t.timeline.speedDoubleClickHint || 'Double-click to set custom speed'
  effective_editing_target = custom_active ? null : editing_speed_target
  is_compact_speed_row = speed_options.length > 5 || effective_editing_target !== null
  active_speed_badge = custom_active
    ? formatCustomSpeedBadge(custom_speed_inc, {
        perSecShort: t.timeline.perSecShort || '/s',
        shortDay: t.timeline.shortDay || 'd',
        shortMonth: t.timeline.shortMonth || 'm',
        shortYear: t.timeline.shortYear || 'y',
      })
    : formatPlaybackSpeedLabel(normalised_speed)

  useEffect(() => {
    editing_speed_target_ref.current = effective_editing_target
    on_select_preset_speed_ref.current = on_select_preset_speed
    playback_speed_ref.current = normalised_speed
  }, [effective_editing_target, normalised_speed, on_select_preset_speed])

  useEffect(() => {
    if (effective_editing_target !== null && speed_input_ref.current) {
      speed_input_ref.current.focus()
      speed_input_ref.current.select()
    }
  }, [effective_editing_target])

  useEffect(() => {
    return () => {
      if (editing_speed_target_ref.current !== null && !edit_settled_ref.current) {
        let parsed = normaliseCustomPlaybackSpeed(editing_speed_draft_ref.current)
        if (parsed !== null && Math.abs(parsed - playback_speed_ref.current) >= 1e-6)
          on_select_preset_speed_ref.current(parsed)
      }
    }
  }, [])

  handle_begin_speed_edit = function (arg0_speed: number) {
    let initial_draft = String(arg0_speed)
    edit_settled_ref.current = false
    editing_speed_draft_ref.current = initial_draft
    editing_speed_target_ref.current = arg0_speed
    set_editing_speed_draft(initial_draft)
    set_editing_speed_target(arg0_speed)
  }

  handle_cancel_speed_edit = function () {
    edit_settled_ref.current = true
    editing_speed_target_ref.current = null
    set_editing_speed_target(null)
  }

  handle_commit_speed_edit = function (arg0_raw_value: string) {
    if (edit_settled_ref.current)
      return
    edit_settled_ref.current = true
    editing_speed_target_ref.current = null
    set_editing_speed_target(null)

    let parsed = normaliseCustomPlaybackSpeed(arg0_raw_value)
    if (parsed !== null && (custom_active || Math.abs(parsed - normalised_speed) >= 1e-6))
      on_select_preset_speed(parsed)
  }

  custom_fields = [
    {
      id: 'dataview-custom-speed-days',
      key: 'days',
      label: t.timeline.dayUnit || 'Day',
      max: 36500,
      value: custom_days_str,
    },
    {
      id: 'dataview-custom-speed-months',
      key: 'months',
      label: t.timeline.monthUnit || 'Month',
      max: 12000,
      value: custom_months_str,
    },
    {
      id: 'dataview-custom-speed-years',
      key: 'years',
      label: t.timeline.yearUnit || 'Year',
      max: 10000,
      value: custom_years_str,
    },
  ]

  popover_class = is_mobile
    ? 'absolute bottom-full mb-2 left-0 right-0 mx-auto z-50 bg-card/95 backdrop-blur-md border border-border p-3 shadow-2xl space-y-2.5'
    : 'absolute bottom-9 left-0 z-50 bg-card/95 backdrop-blur-md border border-border p-3 shadow-2xl space-y-2.5'
  popover_style = {
    width: is_mobile ? 'min(360px, calc(100vw - 24px))' : 'min(340px, calc(100vw - 32px))',
  }

  //Return statement
  return (
    <div
      id="dataview-timeline-settings-popover"
      className={popover_class}
      style={popover_style}
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-border/60 pb-1.5">
        <span className="text-sm font-bold text-foreground flex items-center gap-1.5 whitespace-nowrap">
          <Icon name="update" className="text-sm text-primary shrink-0" />
          <span>{t.timeline.settings}</span>
        </span>
        <button
          type="button"
          onClick={on_close}
          className="text-muted-foreground hover:text-foreground cursor-pointer p-0.5 shrink-0"
          aria-label={t.timeline.closeTimeline}
        >
          <Icon name="close" className="text-xs" />
        </button>
      </div>

      {/* Playback Speed Presets & Custom Increment */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-foreground whitespace-nowrap">{t.timeline.speed}</span>
          <span className="text-xs tabular-nums text-primary font-semibold whitespace-nowrap shrink-0">
            {active_speed_badge}
          </span>
        </div>

        <TooltipProvider delayDuration={120}>
          <div className="flex items-center gap-1 tabular-nums" data-playback-speed-row="true">
            {speed_options.map((arg0_spd) => {
              let is_preset_selected = !custom_active && Math.abs(normalised_speed - arg0_spd) < 1e-6
              let is_editing_this = (
                is_preset_selected &&
                effective_editing_target !== null &&
                Math.abs(effective_editing_target - arg0_spd) < 1e-6
              )
              if (is_editing_this) {
                return (
                  <NumberInput
                    key={`edit-${arg0_spd}`}
                    ref={speed_input_ref}
                    id="dataview-playback-speed-custom-input"
                    aria-label={t.timeline.speed}
                    compact
                    suffix="×"
                    min={MIN_PLAYBACK_SPEED}
                    max={MAX_PLAYBACK_SPEED}
                    step={0.1}
                    precision={3}
                    value={editing_speed_draft}
                    onInput={(arg0_e) => {
                      editing_speed_draft_ref.current = (arg0_e.target as HTMLInputElement).value
                    }}
                    onChange={(arg0_val) => {
                      editing_speed_draft_ref.current = arg0_val
                      set_editing_speed_draft(arg0_val)
                    }}
                    onFocus={(arg0_e) => {
                      arg0_e.currentTarget.select()
                    }}
                    onBlur={(arg0_e) => {
                      let next_target = arg0_e.relatedTarget as HTMLElement | null
                      if (next_target && next_target.closest('[data-speed-preset-btn="true"]')) {
                        handle_cancel_speed_edit()
                        return
                      }
                      handle_commit_speed_edit(arg0_e.currentTarget.value)
                    }}
                    onKeyDown={(arg0_e) => {
                      if (arg0_e.key === 'Enter') {
                        arg0_e.preventDefault()
                        handle_commit_speed_edit(arg0_e.currentTarget.value)
                      } else if (arg0_e.key === 'Escape') {
                        arg0_e.preventDefault()
                        arg0_e.stopPropagation()
                        handle_cancel_speed_edit()
                      }
                    }}
                    containerClassName="w-auto flex-[1.5_0_5.5rem] min-w-[5.5rem] max-w-[6.75rem] border-primary ring-1 ring-primary/50"
                    className="tabular-nums text-center"
                  />
                )
              }
              let rate_str = (snap_to_keyframes && available_keyframes.length > 0)
                ? format_string(
                    t.timeline.rateKeyframesPerSec || '£1£ keyframes/sec',
                    formatEuropeanRateNumber(1000/Math.max(100, 400/arg0_spd), 1)
                  )
                : formatYearsPerSecIncrement(
                    computeSegmentYearsPerSec(current_year, arg0_spd, timeline_milestones),
                    format_string,
                    t.timeline
                  )
              let tip_text = format_string(t.timeline.speedIncrementTooltip || 'Increments by £1£', rate_str)
              let btn_title = is_preset_selected ? `${tip_text} (${double_click_hint})` : tip_text
              return (
                <Tooltip key={arg0_spd}>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      data-speed-preset-btn="true"
                      data-speed-value={String(arg0_spd)}
                      title={btn_title}
                      onMouseDown={(arg0_e) => {
                        if (effective_editing_target !== null) {
                          arg0_e.preventDefault()
                          handle_cancel_speed_edit()
                          on_select_preset_speed(arg0_spd)
                          return
                        }
                        if (arg0_e.detail === 1)
                          dblclick_armed_speed_ref.current = is_preset_selected ? arg0_spd : null
                      }}
                      onClick={() => {
                        if (effective_editing_target !== null)
                          handle_cancel_speed_edit()
                        on_select_preset_speed(arg0_spd)
                      }}
                      onDoubleClick={(arg0_e) => {
                        if (
                          is_preset_selected &&
                          (dblclick_armed_speed_ref.current === arg0_spd || arg0_e.detail === 0)
                        ) {
                          arg0_e.preventDefault()
                          handle_begin_speed_edit(arg0_spd)
                        }
                      }}
                      className={`${
                        is_compact_speed_row ? 'flex-auto px-1' : 'flex-1 px-1.5'
                      } min-w-0 h-[var(--ui-control-height)] inline-flex items-center justify-center text-xs leading-none font-medium rounded-none border text-center whitespace-nowrap transition-colors cursor-pointer ${
                        is_preset_selected
                          ? 'bg-primary text-primary-foreground border-primary'
                          : 'bg-background hover:bg-muted text-muted-foreground hover:text-foreground border-border'
                      }`}
                    >
                      {formatPlaybackSpeedLabel(arg0_spd)}
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="top" className="z-[120]">
                    <div className="flex flex-col gap-0.5">
                      <span>{tip_text}</span>
                      {is_preset_selected && (
                        <span className="text-muted-foreground">{double_click_hint}</span>
                      )}
                    </div>
                  </TooltipContent>
                </Tooltip>
              )
            })}
          </div>
        </TooltipProvider>

        {/* Custom Speed: Day / Month / Year Boxes */}
        <div className="space-y-1.5 pt-1.5 border-t border-border/30">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-foreground whitespace-nowrap">{t.timeline.customSpeed}</span>
            <span className="text-xs text-muted-foreground whitespace-nowrap shrink-0">
              {t.timeline.perSecond || 'per sec'}
            </span>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            {custom_fields.map((arg0_field) => (
              <div key={arg0_field.id} className="min-w-0 space-y-1">
                <label
                  htmlFor={arg0_field.id}
                  className="text-xs text-muted-foreground block whitespace-nowrap leading-tight"
                >
                  {arg0_field.label}
                </label>
                <NumberInput
                  id={arg0_field.id}
                  aria-label={arg0_field.label}
                  compact
                  value={arg0_field.value}
                  onChange={(arg0_v) => on_change_custom_field(arg0_field.key, arg0_v)}
                  onBlur={() => on_blur_custom_field(arg0_field.key)}
                  onKeyDown={(arg0_e) => {
                    if (arg0_e.key === 'Enter')
                      (arg0_e.target as HTMLInputElement).blur()
                  }}
                  min={0}
                  max={arg0_field.max}
                  step={1}
                  precision={0}
                  className="tabular-nums text-right"
                />
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Keyframe Snapping */}
      <div className="pt-2 border-t border-border/40">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-xs font-medium text-foreground">{t.timeline.snap}</div>
            <div className="text-xs text-muted-foreground leading-tight">{t.timeline.snapDescription}</div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={snap_to_keyframes}
            onClick={() => on_toggle_snap_to_keyframes && on_toggle_snap_to_keyframes(!snap_to_keyframes)}
            style={{ minHeight: '1.25rem', minWidth: '2.25rem' }}
            className={`w-9 h-5 flex items-center rounded-full p-0.5 transition-colors cursor-pointer shrink-0 ${
              snap_to_keyframes
                ? 'bg-[var(--toggled-on-colour)] justify-end'
                : 'bg-muted justify-start border border-border'
            }`}
          >
            <div className="w-4 h-4 rounded-full bg-card shadow-xs transition-all shrink-0" />
          </button>
        </div>
      </div>

      {/* Loop Playback */}
      <div className="pt-2 border-t border-border/40">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-xs font-medium text-foreground">{t.timeline.loop}</div>
            <div className="text-xs text-muted-foreground leading-tight">{t.timeline.loopDescription}</div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={is_looping}
            onClick={on_toggle_loop}
            style={{ minHeight: '1.25rem', minWidth: '2.25rem' }}
            className={`w-9 h-5 flex items-center rounded-full p-0.5 transition-colors cursor-pointer shrink-0 ${
              is_looping
                ? 'bg-[var(--toggled-on-colour)] justify-end'
                : 'bg-muted justify-start border border-border'
            }`}
          >
            <div className="w-4 h-4 rounded-full bg-card shadow-xs transition-all shrink-0" />
          </button>
        </div>
      </div>

      {/* Playback Scheduler */}
      {on_open_scheduler && (
        <div className="pt-2 border-t border-border/40">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="text-xs font-medium text-foreground flex items-center gap-1.5">
                <span>{(t.timeline as any)?.scheduler?.title || 'Playback Scheduler'}</span>
                {scheduler_item_count > 0 && (
                  <span className="text-xs text-muted-foreground">({scheduler_item_count})</span>
                )}
              </div>
              <div className="text-xs text-muted-foreground leading-tight">
                {(t.timeline as any)?.scheduler?.description || 'Schedule custom date ranges and speeds'}
              </div>
            </div>
            <button
              id="dataview-timeline-open-scheduler-btn"
              type="button"
              onClick={() => {
                on_close()
                on_open_scheduler()
              }}
              className="h-[var(--ui-control-height)] inline-flex items-center justify-center px-2.5 text-xs leading-none rounded-none border font-medium bg-background hover:bg-muted text-foreground border-border cursor-pointer transition-colors shrink-0"
            >
              {(t.timeline as any)?.scheduler?.configure || 'Open'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
