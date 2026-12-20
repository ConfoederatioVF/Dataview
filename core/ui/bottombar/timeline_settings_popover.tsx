import React from 'react'
import type { TimelineMilestone } from '@framework/utils/uf_date.ts'
import { Icon } from '@ui/components/icon'
import { NumberInput } from '@ui/components/number_input'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@ui/components/tooltip'
import { useLocalisation } from '@localisation'
import {
  SPEED_PRESET_OPTIONS,
  computeCustomIncrementYearsPerSec,
  computeSegmentYearsPerSec,
  formatCustomSpeedBadge,
  formatEuropeanRateNumber,
  formatYearsPerSecIncrement,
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
  isSchedulerEnabled?: boolean
  onBlurCustomField: (arg0_field: keyof CustomSpeedIncrement) => void
  onChangeCustomField: (arg0_field: keyof CustomSpeedIncrement, arg1_val: string) => void
  onClose: () => void
  onOpenScheduler?: () => void
  onSelectPresetSpeed: (arg0_speed: number) => void
  onToggleLoop: () => void
  onToggleSchedulerEnabled?: () => void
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
    isSchedulerEnabled: is_scheduler_enabled = false,
    onBlurCustomField: on_blur_custom_field,
    onChangeCustomField: on_change_custom_field,
    onClose: on_close,
    onOpenScheduler: on_open_scheduler,
    onSelectPresetSpeed: on_select_preset_speed,
    onToggleLoop: on_toggle_loop,
    onToggleSchedulerEnabled: on_toggle_scheduler_enabled,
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
  let format_string: (arg0_template: string, ...arg1_args: any[]) => string
  let localisation = useLocalisation()
  let popover_class: string
  let popover_style: React.CSSProperties
  let speed_options = SPEED_PRESET_OPTIONS
  let t: ReturnType<typeof useLocalisation>['t']

  //Function body
  format_string = localisation.formatString
  t = localisation.t
  custom_active = playback_speed_mode === 'custom' && computeCustomIncrementYearsPerSec(custom_speed_inc) > 0
  active_speed_badge = custom_active
    ? formatCustomSpeedBadge(custom_speed_inc, {
        perSecShort: t.timeline.perSecShort || '/s',
        shortDay: t.timeline.shortDay || 'd',
        shortMonth: t.timeline.shortMonth || 'm',
        shortYear: t.timeline.shortYear || 'y',
      })
    : `${playback_speed}×`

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
    ? 'absolute bottom-full mb-2 left-0 right-0 mx-auto z-50 bg-card/95 backdrop-blur-md border border-border p-3 shadow-2xl space-y-3'
    : 'absolute bottom-9 left-0 z-50 bg-card/95 backdrop-blur-md border border-border p-3 shadow-2xl space-y-3'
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
        <span className="text-xs font-bold text-foreground flex items-center gap-1.5 whitespace-nowrap">
          <Icon name="update" className="text-sm text-primary shrink-0" />
          <span>{t.timeline.settings}</span>
        </span>
        <button
          type="button"
          onClick={on_close}
          className="text-muted-foreground hover:text-foreground text-xs cursor-pointer p-0.5 shrink-0"
          aria-label={t.timeline.closeTimeline}
        >
          <Icon name="close" className="text-xs" />
        </button>
      </div>

      {/* Playback Speed Presets & Custom Increment */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] text-muted-foreground whitespace-nowrap">{t.timeline.speed}</span>
          <span className="text-[11px] tabular-nums text-primary font-semibold whitespace-nowrap shrink-0">
            {active_speed_badge}
          </span>
        </div>

        <TooltipProvider delayDuration={120}>
          <div className="grid grid-cols-5 gap-1 border border-border bg-muted/30 p-1 text-xs tabular-nums">
            {speed_options.map((arg0_spd) => {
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
              let is_preset_selected = !custom_active && playback_speed === arg0_spd
              return (
                <Tooltip key={arg0_spd}>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      title={tip_text}
                      onClick={() => on_select_preset_speed(arg0_spd)}
                      className={`py-1 px-1 text-center whitespace-nowrap transition-colors cursor-pointer ${
                        is_preset_selected
                          ? 'bg-primary text-primary-foreground font-bold shadow-xs'
                          : 'text-muted-foreground hover:text-foreground hover:bg-muted/50'
                      }`}
                    >
                      {arg0_spd}×
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="top" className="z-[120]">
                    <span>{tip_text}</span>
                  </TooltipContent>
                </Tooltip>
              )
            })}
          </div>
        </TooltipProvider>

        {/* Custom Speed: Day / Month / Year Boxes */}
        <div className="space-y-1.5 pt-1.5 border-t border-border/30">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-muted-foreground whitespace-nowrap">{t.timeline.customSpeed}</span>
            <span className="text-[10px] text-muted-foreground whitespace-nowrap shrink-0">
              {t.timeline.perSecond || 'per sec'}
            </span>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {custom_fields.map((arg0_field) => (
              <div key={arg0_field.id} className="min-w-0 space-y-1">
                <label
                  htmlFor={arg0_field.id}
                  className="text-[10px] text-muted-foreground block whitespace-nowrap"
                >
                  {arg0_field.label}
                </label>
                <NumberInput
                  id={arg0_field.id}
                  aria-label={arg0_field.label}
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
                  className="text-xs tabular-nums py-0.5 px-2"
                  containerClassName="h-8"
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
            <div className="text-[10px] text-muted-foreground leading-tight">{t.timeline.snapDescription}</div>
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
            <div className="text-[10px] text-muted-foreground leading-tight">{t.timeline.loopDescription}</div>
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
                  <span className="text-[10px] text-muted-foreground">({scheduler_item_count})</span>
                )}
              </div>
              <div className="text-[10px] text-muted-foreground leading-tight">
                {(t.timeline as any)?.scheduler?.description || 'Schedule custom start/end dates and speeds.'}
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => {
                  on_close()
                  on_open_scheduler()
                }}
                className="h-6 px-2 text-[11px] font-medium bg-muted/60 hover:bg-muted text-foreground border border-border cursor-pointer transition-colors"
              >
                {(t.timeline as any)?.scheduler?.configure || 'Open'}
              </button>
              {on_toggle_scheduler_enabled && (
                <button
                  type="button"
                  role="switch"
                  aria-checked={is_scheduler_enabled}
                  onClick={on_toggle_scheduler_enabled}
                  style={{ minHeight: '1.25rem', minWidth: '2.25rem' }}
                  className={`w-9 h-5 flex items-center rounded-full p-0.5 transition-colors cursor-pointer shrink-0 ${
                    is_scheduler_enabled
                      ? 'bg-[var(--toggled-on-colour)] justify-end'
                      : 'bg-muted justify-start border border-border'
                  }`}
                >
                  <div className="w-4 h-4 rounded-full bg-card shadow-xs transition-all shrink-0" />
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
