import React, { useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { UfDate, type UfDateObject } from '@framework/utils/uf_date.ts'
import { DraggableInfoPopup } from '@ui/components/draggable_info_popup'
import { Icon } from '@ui/components/icon'
import { useLocalisation } from '@localisation'
import {
  compilePlaybackSchedule,
  computeScheduleDurationSec,
  computeSegmentDurationSec,
  createDefaultScheduleItem,
  normaliseScheduleDate,
  resolveActiveScheduleSegment,
  type PlaybackScheduleItem,
  type PlaybackSchedulerConfig,
} from './playback_scheduler_utils'
import {
  computeCustomIncrementYearsPerSec,
  formatCustomSpeedBadge,
  formatEuropeanRateNumber,
  toContinuousTimelineYear,
  type CustomSpeedIncrement,
} from './timeline_speed_utils'

export interface PlaybackSchedulerWindowProps {
  currentYear: number
  isOpen: boolean
  isPlaying: boolean
  maxYear: number
  onChangeConfig: (arg0_next: PlaybackSchedulerConfig) => void
  onClose: () => void
  onJumpYear: (arg0_year: number) => void
  onTogglePlay: () => void
  schedulerConfig: PlaybackSchedulerConfig
}

interface CompactDateFieldsProps {
  currentYear: number
  date: UfDateObject
  label: string
  monthShortNames: string[]
  onChange: (arg0_next: UfDateObject) => void
  useCurrentLabel: string
}


/**
 * Compact structured DD / MM / YYYY + BC/AD date editor for a Playback Scheduler segment boundary.
 *
 * @param {CompactDateFieldsProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
let CompactDateFields: React.FC<CompactDateFieldsProps> = function (arg0_props) {
  //Convert from parameters
  let {
    currentYear: current_year,
    date,
    label,
    monthShortNames: month_short_names,
    onChange: on_change,
    useCurrentLabel: use_current_label,
  } = arg0_props

  //Declare local instance variables
  let [day_draft, set_day_draft] = useState<string | null>(null)
  let era: 'AD' | 'BC' = date.year < 0 ? 'BC' : 'AD'
  let max_day = UfDate.getDaysInMonth(date.year === 0 ? 1 : date.year, date.month)
  let [year_draft, set_year_draft] = useState<string | null>(null)

  //Function body
  let handle_day_change = function (arg0_raw: string) {
    set_day_draft(arg0_raw)
    let trimmed = arg0_raw.trim()
    if (trimmed === '')
      return
    let parsed = parseInt(trimmed, 10)
    if (!Number.isFinite(parsed) || parsed < 1)
      return
    let clamped = Math.max(1, Math.min(max_day, parsed))
    on_change(normaliseScheduleDate({ ...date, day: clamped }))
  }

  let handle_month_change = function (arg0_month: number) {
    on_change(normaliseScheduleDate({ ...date, month: arg0_month }))
  }

  let handle_year_change = function (arg0_raw: string) {
    set_year_draft(arg0_raw)
    let trimmed = arg0_raw.trim()
    if (trimmed === '')
      return
    let parsed = parseInt(trimmed, 10)
    if (!Number.isFinite(parsed) || parsed < 1)
      return
    let abs_y = Math.max(1, Math.min(10000, Math.abs(parsed)))
    let signed_y = era === 'BC' ? -abs_y : Math.min(9999, abs_y)
    on_change(normaliseScheduleDate({ ...date, year: signed_y }))
  }

  let handle_toggle_era = function () {
    let abs_y = Math.max(1, Math.abs(date.year || 1))
    let next_year = era === 'BC' ? Math.min(9999, abs_y) : -Math.min(10000, abs_y)
    on_change(normaliseScheduleDate({ ...date, year: next_year }))
  }

  let handle_use_current = function () {
    set_day_draft(null)
    set_year_draft(null)
    on_change(normaliseScheduleDate(UfDate.fromFractionalYear(current_year)))
  }

  //Return statement
  return (
    <div className="space-y-1 min-w-0">
      <div className="flex items-center justify-between gap-1">
        <span className="text-[10px] uppercase tracking-wider font-semibold text-muted-foreground">
          {label}
        </span>
        <button
          type="button"
          onClick={handle_use_current}
          className="inline-flex items-center gap-0.5 text-[10px] text-muted-foreground hover:text-foreground cursor-pointer transition-colors"
          title={use_current_label}
        >
          <Icon name="my_location" className="text-[11px]" />
        </button>
      </div>
      <div className="flex items-center gap-1">
        <input
          type="number"
          min={1}
          max={max_day}
          value={day_draft !== null ? day_draft : String(date.day)}
          onChange={(arg0_e) => handle_day_change(arg0_e.target.value)}
          onBlur={() => set_day_draft(null)}
          aria-label={`${label} DD`}
          className="w-11 h-7 px-1 text-center text-xs tabular-nums bg-background border border-border text-foreground focus:outline-none focus:border-primary"
          title="DD"
        />
        <select
          value={date.month}
          onChange={(arg0_e) => handle_month_change(parseInt(arg0_e.target.value, 10))}
          aria-label={`${label} MM`}
          className="h-7 px-1 text-xs bg-background border border-border text-foreground focus:outline-none focus:border-primary cursor-pointer"
        >
          {month_short_names.map((arg0_name, arg1_idx) => (
            <option key={arg1_idx + 1} value={arg1_idx + 1} className="bg-card text-foreground">
              {arg0_name}
            </option>
          ))}
        </select>
        <input
          type="number"
          min={1}
          max={10000}
          value={year_draft !== null ? year_draft : String(Math.abs(date.year || 1))}
          onChange={(arg0_e) => handle_year_change(arg0_e.target.value)}
          onBlur={() => set_year_draft(null)}
          aria-label={`${label} YYYY`}
          className="flex-1 min-w-[54px] h-7 px-1.5 text-right text-xs tabular-nums bg-background border border-border text-foreground focus:outline-none focus:border-primary"
          title="YYYY"
        />
        <button
          type="button"
          onClick={handle_toggle_era}
          className="h-7 px-1.5 text-[10px] font-semibold bg-muted/60 hover:bg-muted text-foreground border border-border cursor-pointer transition-colors shrink-0"
          title="BC / AD"
        >
          {era}
        </button>
      </div>
    </div>
  )
}


interface CompactSpeedFieldsProps {
  dayShort: string
  monthShort: string
  onChange: (arg0_next: CustomSpeedIncrement) => void
  speed: CustomSpeedIncrement
  speedLabel: string
  yearShort: string
}


/**
 * Compact `dd / mm / yy` per-second speed editor for a Playback Scheduler segment.
 *
 * @param {CompactSpeedFieldsProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
let CompactSpeedFields: React.FC<CompactSpeedFieldsProps> = function (arg0_props) {
  //Convert from parameters
  let {
    dayShort: day_short,
    monthShort: month_short,
    onChange: on_change,
    speed,
    speedLabel: speed_label,
    yearShort: year_short,
  } = arg0_props

  //Declare local instance variables
  let [drafts, set_drafts] = useState<Partial<Record<keyof CustomSpeedIncrement, string>>>({})
  let fields: Array<{ key: keyof CustomSpeedIncrement; max: number; placeholder: string; unit: string }> = [
    { key: 'days', max: 36500, placeholder: 'dd', unit: day_short },
    { key: 'months', max: 12000, placeholder: 'mm', unit: month_short },
    { key: 'years', max: 10000, placeholder: 'yy', unit: year_short },
  ]

  //Function body
  let handle_field_change = function (arg0_key: keyof CustomSpeedIncrement, arg1_max: number, arg2_raw: string) {
    set_drafts((arg0_prev) => ({ ...arg0_prev, [arg0_key]: arg2_raw }))
    let trimmed = arg2_raw.trim()
    let parsed = trimmed === '' ? 0 : Math.floor(Number(trimmed))
    if (!Number.isFinite(parsed) || parsed < 0)
      return
    let clamped = Math.max(0, Math.min(arg1_max, parsed))
    on_change({
      ...speed,
      [arg0_key]: clamped,
    })
  }

  let handle_field_blur = function (arg0_key: keyof CustomSpeedIncrement) {
    set_drafts((arg0_prev) => {
      let next = { ...arg0_prev }
      delete next[arg0_key]
      return next
    })
  }

  //Return statement
  return (
    <div className="space-y-1">
      <div className="text-[10px] uppercase tracking-wider font-semibold text-muted-foreground">
        {speed_label}
      </div>
      <div className="grid grid-cols-[1fr_auto_1fr_auto_1fr] items-center gap-1">
        {fields.map((arg0_f, arg1_idx) => (
          <React.Fragment key={arg0_f.key}>
            <div className="relative flex items-center">
              <input
                type="number"
                min={0}
                max={arg0_f.max}
                value={drafts[arg0_f.key] !== undefined ? drafts[arg0_f.key] : String(speed[arg0_f.key])}
                onChange={(arg0_e) => handle_field_change(arg0_f.key, arg0_f.max, arg0_e.target.value)}
                onBlur={() => handle_field_blur(arg0_f.key)}
                aria-label={`${speed_label} ${arg0_f.placeholder}`}
                className="w-full h-7 pl-1.5 pr-6 text-right text-xs tabular-nums bg-background border border-border text-foreground focus:outline-none focus:border-primary"
              />
              <span className="pointer-events-none absolute right-1.5 text-[10px] text-muted-foreground font-medium">
                {arg0_f.unit}
              </span>
            </div>
            {arg1_idx < fields.length - 1 && (
              <span className="text-xs text-muted-foreground/70 select-none">/</span>
            )}
          </React.Fragment>
        ))}
      </div>
    </div>
  )
}


/**
 * Separate draggable & resizable Playback Scheduler window portalled to `document.body`.
 * Allows users to define chronologically ordered date ranges with custom `dd/mm/yy` per-second speeds.
 *
 * @param {PlaybackSchedulerWindowProps} arg0_props
 *
 * @returns {React.ReactPortal | null}
 */
export let PlaybackSchedulerWindow: React.FC<PlaybackSchedulerWindowProps> = function (arg0_props) {
  //Convert from parameters
  let {
    currentYear: current_year,
    isOpen: is_open,
    isPlaying: is_playing,
    maxYear: max_year,
    onChangeConfig: on_change_config,
    onClose: on_close,
    onJumpYear: on_jump_year,
    onTogglePlay: on_toggle_play,
    schedulerConfig: scheduler_config,
  } = arg0_props

  //Declare local instance variables
  let localisation = useLocalisation()
  let format_string = localisation.formatString
  let t = localisation.t
  let sched_t = (t.timeline as any)?.scheduler || {}
  let month_short_names = t.datePicker?.monthsShort || [
    'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
  ]

  let compiled = useMemo(() => compilePlaybackSchedule(scheduler_config.items), [scheduler_config.items])
  let active_segment = useMemo(
    () => (scheduler_config.enabled ? resolveActiveScheduleSegment(current_year, compiled) : null),
    [compiled, current_year, scheduler_config.enabled]
  )
  let total_duration_sec = useMemo(() => computeScheduleDurationSec(compiled), [compiled])

  //Guard clauses
  if (!is_open || typeof document === 'undefined')
    return null

  //Function body
  let handle_toggle_enabled = function () {
    on_change_config({
      ...scheduler_config,
      enabled: !scheduler_config.enabled,
    })
  }

  let handle_add_item = function () {
    let next_item = createDefaultScheduleItem(scheduler_config.items, current_year, max_year)
    on_change_config({
      ...scheduler_config,
      items: [...scheduler_config.items, next_item],
    })
  }

  let handle_update_item = function (arg0_id: string, arg1_updater: (arg0_prev: PlaybackScheduleItem) => PlaybackScheduleItem) {
    on_change_config({
      ...scheduler_config,
      items: scheduler_config.items.map((arg0_item) => (arg0_item.id === arg0_id ? arg1_updater(arg0_item) : arg0_item)),
    })
  }

  let handle_remove_item = function (arg0_id: string) {
    on_change_config({
      ...scheduler_config,
      items: scheduler_config.items.filter((arg0_item) => arg0_item.id !== arg0_id),
    })
  }

  let handle_move_item = function (arg0_index: number, arg1_delta: number) {
    let target_idx = arg0_index + arg1_delta
    if (target_idx < 0 || target_idx >= scheduler_config.items.length)
      return
    let next_items = [...scheduler_config.items]
    let [moved] = next_items.splice(arg0_index, 1)
    next_items.splice(target_idx, 0, moved)
    on_change_config({
      ...scheduler_config,
      items: next_items,
    })
  }

  let handle_sort_by_date = function () {
    let sorted = [...scheduler_config.items].sort((arg0_a, arg1_b) => {
      let a_cont = toContinuousTimelineYear(UfDate.toFractionalYear(normaliseScheduleDate(arg0_a.startDate)))
      let b_cont = toContinuousTimelineYear(UfDate.toFractionalYear(normaliseScheduleDate(arg1_b.startDate)))
      return a_cont - b_cont
    })
    on_change_config({
      ...scheduler_config,
      items: sorted,
    })
  }

  let handle_clear_all = function () {
    on_change_config({
      ...scheduler_config,
      items: [],
    })
  }

  let window_header = (
    <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-border bg-card/90">
      <div className="flex items-center gap-2 min-w-0">
        <Icon name="schedule" className="text-primary text-base shrink-0" />
        <span className="font-bold text-foreground text-xs tracking-wide truncate">
          {sched_t.title || 'Playback Scheduler'}
        </span>
        {scheduler_config.items.length > 0 && (
          <span className="inline-flex items-center h-[18px] px-1.5 text-[10px] leading-none bg-muted text-muted-foreground border border-border font-medium shrink-0">
            {format_string(sched_t.segmentCount || '£1£ items', scheduler_config.items.length)}
          </span>
        )}
      </div>

      <div className="flex items-center gap-2 shrink-0">
        <div className="flex items-center gap-1.5">
          <span className={`text-[10px] font-semibold uppercase tracking-wider ${scheduler_config.enabled ? 'text-toggled' : 'text-muted-foreground'}`}>
            {scheduler_config.enabled ? (sched_t.enabled || 'Enabled') : (sched_t.disabled || 'Off')}
          </span>
          <button
            id="dataview-playback-scheduler-enable-toggle"
            type="button"
            role="switch"
            aria-checked={scheduler_config.enabled}
            onClick={handle_toggle_enabled}
            style={{ minHeight: '1.15rem', minWidth: '2.1rem' }}
            className={`w-8 h-[18px] flex items-center rounded-full p-0.5 transition-colors cursor-pointer shrink-0 ${
              scheduler_config.enabled
                ? 'bg-[var(--toggled-on-colour)] justify-end'
                : 'bg-muted justify-start border border-border'
            }`}
            title={sched_t.enabled || 'Enable Playback Scheduler'}
          >
            <div className="w-3.5 h-3.5 rounded-full bg-card shadow-xs transition-all shrink-0" />
          </button>
        </div>

        <button
          id="dataview-playback-scheduler-close-btn"
          type="button"
          onClick={on_close}
          className="flex items-center justify-center h-6 w-6 text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors cursor-pointer shrink-0"
          title={t.timeline.closeTimeline || 'Close'}
          aria-label={t.timeline.closeTimeline || 'Close'}
        >
          <Icon name="close" className="text-sm" />
        </button>
      </div>
    </div>
  )

  let popup = (
    <DraggableInfoPopup
      id="dataview-playback-scheduler-window"
      centerOnScreen={true}
      defaultWidth={520}
      defaultHeight={460}
      minWidth={380}
      minHeight={280}
      maxHeight={720}
      header={window_header}
      resizable={true}
    >
      {/* Subtitle & Status Strip */}
      <div className="px-3 py-2 border-b border-border/50 bg-muted/20 flex items-center justify-between gap-2 shrink-0">
        <span className="text-[11px] text-muted-foreground leading-snug">
          {sched_t.description || 'When enabled, pressing Play follows these date segments in chronological order.'}
        </span>
        {compiled.length > 0 && (
          <span className="text-[11px] tabular-nums text-foreground font-medium whitespace-nowrap shrink-0">
            {format_string(sched_t.totalDuration || 'Total: £1£s', formatEuropeanRateNumber(total_duration_sec, 1))}
          </span>
        )}
      </div>

      {/* Scrollable Segment List */}
      <div className="flex-1 overflow-y-auto p-3 space-y-2.5 custom-scrollbar min-h-0">
        {scheduler_config.items.length === 0 ? (
          <div className="border border-dashed border-border bg-muted/15 p-6 text-center space-y-2.5">
            <Icon name="playlist_play" className="text-2xl text-muted-foreground mx-auto block" />
            <div className="text-xs font-semibold text-foreground">
              {sched_t.emptyTitle || 'No playback segments scheduled'}
            </div>
            <div className="text-[11px] text-muted-foreground max-w-xs mx-auto leading-relaxed">
              {sched_t.emptyDesc || 'Add one or more segments with a Start Date, End Date, and dd/mm/yy per-second speed.'}
            </div>
            <button
              id="dataview-playback-scheduler-add-empty-btn"
              type="button"
              onClick={handle_add_item}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-medium cursor-pointer transition-colors"
            >
              <Icon name="add" className="text-sm" />
              <span>{sched_t.addSegment || 'Add Segment'}</span>
            </button>
          </div>
        ) : (
          scheduler_config.items.map((arg0_item, arg1_idx) => {
            let start_cont = toContinuousTimelineYear(UfDate.toFractionalYear(normaliseScheduleDate(arg0_item.startDate)))
            let end_cont = toContinuousTimelineYear(UfDate.toFractionalYear(normaliseScheduleDate(arg0_item.endDate)))
            let yps = computeCustomIncrementYearsPerSec(arg0_item.speed)
            let is_range_invalid = end_cont <= start_cont + 1e-7
            let is_speed_invalid = yps <= 0
            let seg_duration = computeSegmentDurationSec(arg0_item)
            let is_active = Boolean(active_segment && active_segment.id === arg0_item.id)
            let speed_badge = formatCustomSpeedBadge(arg0_item.speed, {
              perSecShort: t.timeline.perSecShort || '/s',
              shortDay: t.timeline.shortDay || 'd',
              shortMonth: t.timeline.shortMonth || 'm',
              shortYear: t.timeline.shortYear || 'y',
            })

            return (
              <div
                key={arg0_item.id}
                data-scheduler-item-id={arg0_item.id}
                className={`border p-2.5 space-y-2 transition-colors ${
                  is_active
                    ? 'border-toggled bg-toggled/10'
                    : (is_range_invalid || is_speed_invalid)
                      ? 'border-primary/70 bg-primary/5'
                      : 'border-border bg-background/50'
                }`}
              >
                {/* Row Header */}
                <div className="flex items-center justify-between gap-2 pb-1 border-b border-border/40">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className={`inline-flex items-center justify-center h-[18px] px-1.5 text-[10px] leading-none font-semibold border shrink-0 ${
                      is_active
                        ? 'border-toggled bg-toggled/20 text-foreground'
                        : 'border-border bg-muted/50 text-muted-foreground'
                    }`}>
                      #{arg1_idx + 1}
                    </span>
                    <span className="text-[11px] font-medium text-foreground truncate tabular-nums">
                      {speed_badge}
                    </span>
                    {seg_duration !== null && (
                      <span className="text-[10px] text-muted-foreground tabular-nums shrink-0">
                        (~{formatEuropeanRateNumber(seg_duration, 1)}s)
                      </span>
                    )}
                    {is_active && (
                      <span className="inline-flex items-center h-[18px] px-1.5 text-[10px] leading-none border border-toggled bg-toggled/20 text-foreground font-semibold shrink-0">
                        {sched_t.activeBadge || 'Active'}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => on_jump_year(UfDate.toFractionalYear(normaliseScheduleDate(arg0_item.startDate)))}
                      className="h-6 w-6 flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted/60 cursor-pointer transition-colors"
                      title={sched_t.jumpToStart || 'Jump to segment start'}
                    >
                      <Icon name="skip_next" className="text-sm" />
                    </button>
                    <button
                      type="button"
                      disabled={arg1_idx === 0}
                      onClick={() => handle_move_item(arg1_idx, -1)}
                      className="h-6 w-6 flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted/60 disabled:opacity-30 cursor-pointer transition-colors"
                      title={sched_t.moveUp || 'Move up'}
                    >
                      <Icon name="arrow_upward" className="text-xs" />
                    </button>
                    <button
                      type="button"
                      disabled={arg1_idx === scheduler_config.items.length - 1}
                      onClick={() => handle_move_item(arg1_idx, 1)}
                      className="h-6 w-6 flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted/60 disabled:opacity-30 cursor-pointer transition-colors"
                      title={sched_t.moveDown || 'Move down'}
                    >
                      <Icon name="arrow_downward" className="text-xs" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handle_remove_item(arg0_item.id)}
                      className="h-6 w-6 flex items-center justify-center text-muted-foreground hover:text-primary hover:bg-primary/15 cursor-pointer transition-colors"
                      title={sched_t.removeSegment || 'Remove segment'}
                    >
                      <Icon name="delete" className="text-sm" />
                    </button>
                  </div>
                </div>

                {/* Start & End Date Grid */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <CompactDateFields
                    currentYear={current_year}
                    date={arg0_item.startDate}
                    label={sched_t.startDate || 'Start Date'}
                    monthShortNames={month_short_names}
                    onChange={(arg0_d) => handle_update_item(arg0_item.id, (arg0_prev) => ({ ...arg0_prev, startDate: arg0_d }))}
                    useCurrentLabel={sched_t.useCurrentDate || 'Use current timeline date'}
                  />
                  <CompactDateFields
                    currentYear={current_year}
                    date={arg0_item.endDate}
                    label={sched_t.endDate || 'End Date'}
                    monthShortNames={month_short_names}
                    onChange={(arg0_d) => handle_update_item(arg0_item.id, (arg0_prev) => ({ ...arg0_prev, endDate: arg0_d }))}
                    useCurrentLabel={sched_t.useCurrentDate || 'Use current timeline date'}
                  />
                </div>

                {/* Speed dd/mm/yy per sec */}
                <CompactSpeedFields
                  dayShort={sched_t.dayShort || 'dd'}
                  monthShort={sched_t.monthShort || 'mm'}
                  onChange={(arg0_spd) => handle_update_item(arg0_item.id, (arg0_prev) => ({ ...arg0_prev, speed: arg0_spd }))}
                  speed={arg0_item.speed}
                  speedLabel={sched_t.speedLabel || 'Playback Speed (dd/mm/yy per sec)'}
                  yearShort={sched_t.yearShort || 'yy'}
                />

                {/* Inline Validation Warning */}
                {(is_range_invalid || is_speed_invalid) && (
                  <div className="flex items-center gap-1.5 text-[11px] text-primary pt-0.5">
                    <Icon name="warning" className="text-xs shrink-0" />
                    <span>
                      {is_range_invalid
                        ? (sched_t.invalidRange || 'End date must be after start date.')
                        : (sched_t.invalidSpeed || 'Playback speed must be greater than zero.')}
                    </span>
                  </div>
                )}
              </div>
            )
          })
        )}
      </div>

      {/* Footer Actions */}
      <div className="px-3 py-2 border-t border-border bg-card/90 flex items-center justify-between gap-2 flex-wrap shrink-0">
        <div className="flex items-center gap-1.5">
          <button
            id="dataview-playback-scheduler-add-btn"
            type="button"
            onClick={handle_add_item}
            className="inline-flex items-center gap-1 h-7 px-2.5 bg-muted/60 hover:bg-muted text-foreground border border-border text-xs font-medium cursor-pointer transition-colors"
          >
            <Icon name="add" className="text-sm" />
            <span>{sched_t.addSegment || 'Add Segment'}</span>
          </button>
          {scheduler_config.items.length >= 2 && (
            <button
              type="button"
              onClick={handle_sort_by_date}
              className="inline-flex items-center gap-1 h-7 px-2 bg-muted/40 hover:bg-muted text-muted-foreground hover:text-foreground border border-border text-[11px] font-medium cursor-pointer transition-colors"
              title={sched_t.sortByDate || 'Sort chronologically'}
            >
              <Icon name="sort" className="text-sm" />
              <span>{sched_t.sortByDate || 'Sort'}</span>
            </button>
          )}
          {scheduler_config.items.length > 0 && (
            <button
              type="button"
              onClick={handle_clear_all}
              className="inline-flex items-center gap-1 h-7 px-2 bg-muted/40 hover:bg-primary/20 text-muted-foreground hover:text-primary border border-border hover:border-primary/50 text-[11px] font-medium cursor-pointer transition-colors"
              title={sched_t.clearAll || 'Clear all'}
            >
              <Icon name="delete_sweep" className="text-sm" />
              <span>{sched_t.clearAll || 'Clear'}</span>
            </button>
          )}
        </div>

        <button
          id="dataview-playback-scheduler-play-btn"
          type="button"
          onClick={on_toggle_play}
          className="inline-flex items-center gap-1.5 h-7 px-3 bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-semibold cursor-pointer transition-colors shadow-xs"
        >
          <Icon name={is_playing ? 'pause' : 'play_arrow'} className="text-sm" />
          <span>{is_playing ? t.timeline.pause : t.timeline.play}</span>
        </button>
      </div>
    </DraggableInfoPopup>
  )

  //Return statement
  return createPortal(popup, document.body)
}

export default PlaybackSchedulerWindow
