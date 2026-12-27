import React, { useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { UfDate, type UfDateObject } from '@framework/utils/uf_date.ts'
import { DraggableInfoPopup } from '@ui/components/draggable_info_popup'
import { Icon } from '@ui/components/icon'
import { NumberInput } from '@ui/components/number_input'
import { OnOffToggle } from '@ui/components/on_off_toggle'
import { useLocalisation } from '@localisation'
import {
  buildPlaybackScheduleExportFilename,
  compilePlaybackSchedule,
  computeScheduleDurationSec,
  createDefaultDelayItem,
  createDefaultScheduleItem,
  formatScheduleDuration,
  normaliseScheduleDate,
  parsePlaybackScheduleJson,
  resolveActiveScheduleSegment,
  serialisePlaybackScheduleJson,
  type PlaybackScheduleItem,
  type PlaybackSchedulerConfig,
} from './playback_scheduler_utils'
import {
  computeCustomIncrementYearsPerSec,
  toContinuousTimelineYear,
  type CustomSpeedIncrement,
} from './timeline_speed_utils'

export interface PlaybackSchedulerWindowProps {
  activeItemId?: string | null
  currentYear: number
  isOpen: boolean
  maxYear: number
  onChangeConfig: (arg0_next: PlaybackSchedulerConfig) => void
  onClose: () => void
  schedulerConfig: PlaybackSchedulerConfig
}

interface CompactDateFieldsProps {
  adLabel: string
  bcLabel: string
  date: UfDateObject
  label: string
  monthShortNames: string[]
  onChange: (arg0_next: UfDateObject) => void
}

interface CompactSpeedFieldsProps {
  daysPlural: string
  daySingular: string
  monthSingular: string
  monthsPlural: string
  onChange: (arg0_next: CustomSpeedIncrement) => void
  perSecondLabel: string
  speed: CustomSpeedIncrement
  speedLabel: string
  yearSingular: string
  yearsPlural: string
}


/**
 * Compact structured DD/MM/YYYY + BC/AD date editor for a Playback Scheduler interval boundary.
 *
 * @param {CompactDateFieldsProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
let CompactDateFields: React.FC<CompactDateFieldsProps> = function (arg0_props) {
  //Convert from parameters
  let {
    adLabel: ad_label,
    bcLabel: bc_label,
    date,
    label,
    monthShortNames: month_short_names,
    onChange: on_change,
  } = arg0_props

  //Declare local instance variables
  let era: 'AD' | 'BC' = date.year < 0 ? 'BC' : 'AD'
  let max_day = UfDate.getDaysInMonth(date.year === 0 ? 1 : date.year, date.month)

  //Function body
  let handle_day_change = function (arg0_raw: string) {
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

  let handle_toggle_era = function () {
    let abs_y = Math.max(1, Math.abs(date.year || 1))
    let next_year = era === 'BC' ? Math.min(9999, abs_y) : -Math.min(10000, abs_y)
    on_change(normaliseScheduleDate({ ...date, year: next_year }))
  }

  let handle_year_change = function (arg0_raw: string) {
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

  //Return statement
  return (
    <div className="space-y-1 min-w-0">
      <div className="text-xs leading-tight font-medium text-muted-foreground whitespace-nowrap">
        {label}
      </div>
      <div className="flex items-center gap-1 min-w-0">
        <NumberInput
          compact
          min={1}
          max={max_day}
          step={1}
          precision={0}
          value={date.day}
          onChange={handle_day_change}
          aria-label={`${label} DD`}
          title="DD"
          containerClassName="w-[54px] shrink-0"
          className="px-1 text-center tabular-nums"
        />
        <select
          value={date.month}
          onChange={(arg0_e) => handle_month_change(parseInt(arg0_e.target.value, 10))}
          aria-label={`${label} MM`}
          className="h-[var(--ui-control-height)] px-1.5 text-xs bg-background border border-border text-foreground rounded-none focus:outline-none focus:ring-1 focus:ring-ring cursor-pointer shrink-0"
        >
          {month_short_names.map((arg0_name, arg1_idx) => (
            <option key={arg1_idx + 1} value={arg1_idx + 1} className="bg-card text-foreground">
              {arg0_name}
            </option>
          ))}
        </select>
        <NumberInput
          compact
          min={1}
          max={10000}
          step={1}
          precision={0}
          value={Math.abs(date.year || 1)}
          onChange={handle_year_change}
          aria-label={`${label} YYYY`}
          title="YYYY"
          containerClassName="flex-1 w-auto min-w-[70px]"
          className="px-1.5 text-right tabular-nums"
        />
        <button
          type="button"
          onClick={handle_toggle_era}
          className="h-[var(--ui-control-height)] px-2 text-xs leading-none font-bold bg-background hover:bg-muted text-foreground border border-border rounded-none cursor-pointer transition-colors whitespace-nowrap shrink-0"
          title={`${bc_label}/${ad_label}`}
        >
          {era === 'BC' ? bc_label : ad_label}
        </button>
      </div>
    </div>
  )
}


/**
 * Compact per-second speed editor (`Days`, `Months`, `Years`) for a Playback Scheduler interval.
 *
 * @param {CompactSpeedFieldsProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
let CompactSpeedFields: React.FC<CompactSpeedFieldsProps> = function (arg0_props) {
  //Convert from parameters
  let {
    daysPlural: days_plural,
    daySingular: day_singular,
    monthSingular: month_singular,
    monthsPlural: months_plural,
    onChange: on_change,
    perSecondLabel: per_second_label,
    speed,
    speedLabel: speed_label,
    yearSingular: year_singular,
    yearsPlural: years_plural,
  } = arg0_props

  //Declare local instance variables
  let fields: Array<{ key: keyof CustomSpeedIncrement; max: number; plural: string; singular: string }> = [
    { key: 'days', max: 36500, plural: days_plural, singular: day_singular },
    { key: 'months', max: 12000, plural: months_plural, singular: month_singular },
    { key: 'years', max: 10000, plural: years_plural, singular: year_singular },
  ]

  //Function body
  let handle_field_change = function (arg0_key: keyof CustomSpeedIncrement, arg1_max: number, arg2_raw: string) {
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

  //Return statement
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs leading-tight font-medium text-muted-foreground">
          {speed_label}
        </span>
        <span className="text-xs leading-tight text-muted-foreground whitespace-nowrap shrink-0">
          {per_second_label}
        </span>
      </div>
      <div className="grid grid-cols-3 gap-1.5">
        {fields.map((arg0_f) => {
          let unit_label = speed[arg0_f.key] === 1 ? arg0_f.singular : arg0_f.plural
          return (
            <NumberInput
              key={arg0_f.key}
              compact
              min={0}
              max={arg0_f.max}
              step={1}
              precision={0}
              suffix={unit_label}
              value={speed[arg0_f.key]}
              onChange={(arg0_v) => handle_field_change(arg0_f.key, arg0_f.max, arg0_v)}
              aria-label={`${speed_label} (${arg0_f.plural})`}
              className="text-right tabular-nums"
            />
          )
        })}
      </div>
    </div>
  )
}


/**
 * Separate draggable & resizable Playback Scheduler window portalled to `document.body`.
 * Allows users to schedule date intervals and Delay blocks (with optional on-screen countdowns).
 *
 * @param {PlaybackSchedulerWindowProps} arg0_props
 *
 * @returns {React.ReactPortal | null}
 */
export let PlaybackSchedulerWindow: React.FC<PlaybackSchedulerWindowProps> = function (arg0_props) {
  //Convert from parameters
  let {
    activeItemId: active_item_id = null,
    currentYear: current_year,
    isOpen: is_open,
    maxYear: max_year,
    onChangeConfig: on_change_config,
    onClose: on_close,
    schedulerConfig: scheduler_config,
  } = arg0_props

  //Declare local instance variables
  let compiled = useMemo(
    () => compilePlaybackSchedule(scheduler_config.items, current_year),
    [current_year, scheduler_config.items]
  )
  let active_segment = useMemo(
    () => (scheduler_config.enabled ? resolveActiveScheduleSegment(current_year, compiled) : null),
    [compiled, current_year, scheduler_config.enabled]
  )
  let formatted_total_duration = useMemo(
    () => formatScheduleDuration(computeScheduleDurationSec(compiled)),
    [compiled]
  )
  let file_input_ref = useRef<HTMLInputElement>(null)
  let [io_notice, set_io_notice] = useState<{ kind: 'error' | 'success'; message: string } | null>(null)
  let localisation = useLocalisation()
  let format = localisation.format
  let t = localisation.t
  let sched_t = (t.timeline as any)?.scheduler || {}
  let month_short_names = t.datePicker?.monthsShort || [
    'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
  ]

  //Guard clauses
  if (!is_open || typeof document === 'undefined')
    return null

  //Function body
  let handle_add_delay = function () {
    let next_delay = createDefaultDelayItem(current_year)
    set_io_notice(null)
    on_change_config({
      ...scheduler_config,
      items: [...scheduler_config.items, next_delay],
    })
  }

  let handle_add_interval = function () {
    let next_item = createDefaultScheduleItem(scheduler_config.items, current_year, max_year)
    set_io_notice(null)
    on_change_config({
      ...scheduler_config,
      items: [...scheduler_config.items, next_item],
    })
  }

  let handle_export_json = function () {
    let json_text = serialisePlaybackScheduleJson(scheduler_config)
    let blob = new Blob([json_text], { type: 'application/json;charset=utf-8;' })
    let url = URL.createObjectURL(blob)
    let link = document.createElement('a')
    link.href = url
    link.download = buildPlaybackScheduleExportFilename(scheduler_config)
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
    set_io_notice(null)
  }

  let handle_import_file_change = function (arg0_e: React.ChangeEvent<HTMLInputElement>) {
    let input = arg0_e.target
    let file = input.files?.[0]
    if (!file)
      return

    file.text()
      .then((arg0_text) => {
        let parsed = parsePlaybackScheduleJson(arg0_text, scheduler_config.enabled)
        if (!parsed.config) {
          let err_msg = sched_t.importErrorInvalidSchema || 'Invalid playback schedule format in JSON file.'
          if (parsed.error === 'invalid_json')
            err_msg = sched_t.importErrorInvalidJson || 'Could not parse JSON file. Please check the file syntax.'
          else if (parsed.error === 'empty')
            err_msg = sched_t.importErrorEmpty || 'The selected JSON file contains no schedule items.'
          set_io_notice({ kind: 'error', message: err_msg })
          return
        }

        on_change_config(parsed.config)
        let count = parsed.config.items.length
        let ok_msg = count === 1
          ? (sched_t.importSuccessSingle || 'Imported 1 schedule item.')
          : format(sched_t.importSuccess || 'Imported £1£ schedule items.', String(count))
        set_io_notice({ kind: 'success', message: ok_msg })
      })
      .catch((arg0_err) => {
        console.error('[PlaybackSchedulerWindow] Failed reading schedule JSON:', arg0_err)
        set_io_notice({
          kind: 'error',
          message: sched_t.importErrorInvalidJson || 'Could not parse JSON file. Please check the file syntax.',
        })
      })
      .finally(() => {
        input.value = ''
      })
  }

  let handle_move_item = function (arg0_idx: number, arg1_delta: -1 | 1) {
    let target = arg0_idx + arg1_delta
    if (target < 0 || target >= scheduler_config.items.length)
      return
    let next_items = [...scheduler_config.items]
    let tmp = next_items[arg0_idx]
    next_items[arg0_idx] = next_items[target]
    next_items[target] = tmp
    set_io_notice(null)
    on_change_config({
      ...scheduler_config,
      items: next_items,
    })
  }

  let handle_remove_item = function (arg0_id: string) {
    set_io_notice(null)
    on_change_config({
      ...scheduler_config,
      items: scheduler_config.items.filter((arg0_item) => arg0_item.id !== arg0_id),
    })
  }

  let handle_toggle_enabled = function () {
    set_io_notice(null)
    on_change_config({
      ...scheduler_config,
      enabled: !scheduler_config.enabled,
    })
  }

  let handle_trigger_import = function () {
    file_input_ref.current?.click()
  }

  let handle_update_item = function (
    arg0_id: string,
    arg1_updater: (arg0_prev: PlaybackScheduleItem) => PlaybackScheduleItem
  ) {
    set_io_notice(null)
    on_change_config({
      ...scheduler_config,
      items: scheduler_config.items.map((arg0_item) => (arg0_item.id === arg0_id ? arg1_updater(arg0_item) : arg0_item)),
    })
  }

  let window_title = `${sched_t.title || 'Playback Scheduler'} (${formatted_total_duration})`

  let window_header = (
    <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-border bg-card/90">
      <div className="flex items-center gap-2 min-w-0">
        <Icon name="schedule" className="text-primary text-sm shrink-0" />
        <span
          id="dataview-playback-scheduler-title"
          className="font-bold text-foreground text-sm tracking-wide truncate tabular-nums"
          title={window_title}
        >
          {window_title}
        </span>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        <div className="flex items-center gap-1.5">
          <span className={`text-xs font-semibold uppercase tracking-wider ${scheduler_config.enabled ? 'text-toggled' : 'text-muted-foreground'}`}>
            {scheduler_config.enabled ? (sched_t.enabled || 'Enabled') : (sched_t.disabled || 'Off')}
          </span>
          <button
            id="dataview-playback-scheduler-enable-toggle"
            type="button"
            role="switch"
            aria-checked={scheduler_config.enabled}
            onClick={handle_toggle_enabled}
            style={{ minHeight: '1.25rem', minWidth: '2.25rem' }}
            className={`w-9 h-5 flex items-center rounded-full p-0.5 transition-colors cursor-pointer shrink-0 ${
              scheduler_config.enabled
                ? 'bg-[var(--toggled-on-colour)] justify-end'
                : 'bg-muted justify-start border border-border'
            }`}
            title={sched_t.enabled || 'Enabled'}
          >
            <div className="w-4 h-4 rounded-full bg-card shadow-xs transition-all shrink-0" />
          </button>
        </div>

        <button
          id="dataview-playback-scheduler-close-btn"
          type="button"
          onClick={() => {
            set_io_notice(null)
            on_close()
          }}
          className="flex items-center justify-center h-[var(--ui-control-height)] w-[var(--ui-control-height)] text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors cursor-pointer shrink-0"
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
      defaultWidth={590}
      minWidth={360}
      minHeight={180}
      maxHeight={560}
      header={window_header}
      resizable={true}
    >
      {/* Scrollable Schedule Items (Delays & Intervals) */}
      <div className="flex-1 bg-card overflow-y-auto p-2.5 space-y-2 custom-scrollbar min-h-0">
        {scheduler_config.items.length === 0 ? (
          <div className="border border-dashed border-border bg-muted/15 px-4 py-6 text-center text-xs text-muted-foreground">
            {sched_t.emptyTitle || 'No items scheduled.'}
          </div>
        ) : (
          scheduler_config.items.map((arg0_item, arg1_idx) => {
            let is_delay = arg0_item.type === 'delay'
            let is_active = Boolean(
              scheduler_config.enabled && (
                (active_item_id !== null && active_item_id === arg0_item.id) ||
                (active_item_id === null && active_segment && active_segment.id === arg0_item.id)
              )
            )

            let reorder_controls = (
              <div className="flex items-center gap-0.5 shrink-0">
                <button
                  type="button"
                  disabled={arg1_idx === 0}
                  onClick={() => handle_move_item(arg1_idx, -1)}
                  className="h-6 w-6 flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer transition-colors"
                  title={sched_t.moveUp || 'Move up'}
                  aria-label={sched_t.moveUp || 'Move up'}
                >
                  <Icon name="arrow_upward" size={13} />
                </button>
                <button
                  type="button"
                  disabled={arg1_idx === scheduler_config.items.length - 1}
                  onClick={() => handle_move_item(arg1_idx, 1)}
                  className="h-6 w-6 flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer transition-colors"
                  title={sched_t.moveDown || 'Move down'}
                  aria-label={sched_t.moveDown || 'Move down'}
                >
                  <Icon name="arrow_downward" size={13} />
                </button>
                <button
                  type="button"
                  onClick={() => handle_remove_item(arg0_item.id)}
                  className="h-6 w-6 flex items-center justify-center text-muted-foreground hover:text-primary hover:bg-primary/15 cursor-pointer transition-colors"
                  title={sched_t.removeSegment || 'Remove item'}
                  aria-label={sched_t.removeSegment || 'Remove item'}
                >
                  <Icon name="delete" size={14} />
                </button>
              </div>
            )

            if (is_delay) {
              let delay_sec = Math.max(1, Math.min(300, Math.round(Number(arg0_item.delaySeconds) || 3)))
              let show_cd = arg0_item.showCountdown !== false

              return (
                <div
                  key={arg0_item.id}
                  data-scheduler-item-id={arg0_item.id}
                  data-scheduler-item-type="delay"
                  className={`border p-2.5 space-y-2 transition-colors ${
                    is_active
                      ? 'border-toggled/70 bg-toggled/5'
                      : 'border-border bg-background/50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 font-semibold text-xs text-foreground">
                      <Icon name="schedule" size={15} className="text-primary shrink-0" />
                      <span>{sched_t.delayLabel || 'Delay'}</span>
                    </div>
                    {reorder_controls}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-muted-foreground whitespace-nowrap">
                        {sched_t.delayDuration || 'Duration'}
                      </span>
                      <NumberInput
                        compact
                        min={1}
                        max={300}
                        step={1}
                        precision={0}
                        suffix={sched_t.secondsShort || 's'}
                        value={delay_sec}
                        onChange={(arg0_v) => {
                          let parsed = parseInt(arg0_v.trim(), 10)
                          if (!Number.isFinite(parsed) || parsed < 1)
                            return
                          let clamped = Math.max(1, Math.min(300, parsed))
                          handle_update_item(arg0_item.id, (arg0_prev) => ({
                            ...arg0_prev,
                            delaySeconds: clamped,
                          }))
                        }}
                        aria-label={sched_t.delayDuration || 'Delay duration'}
                        containerClassName="w-[88px] h-6"
                        className="text-right tabular-nums"
                      />
                    </div>

                    <div className="flex items-center gap-2">
                      <span className="text-xs text-muted-foreground whitespace-nowrap">
                        {sched_t.onScreenCountdown || 'On-Screen Countdown'}
                      </span>
                      <OnOffToggle
                        checked={show_cd}
                        dataTestAttr="data-scheduler-countdown-toggle"
                        onToggle={(arg0_next) =>
                          handle_update_item(arg0_item.id, (arg0_prev) => ({
                            ...arg0_prev,
                            showCountdown: arg0_next,
                          }))
                        }
                      />
                    </div>
                  </div>
                </div>
              )
            }

            let start_cont = toContinuousTimelineYear(UfDate.toFractionalYear(normaliseScheduleDate(arg0_item.startDate)))
            let end_cont = toContinuousTimelineYear(UfDate.toFractionalYear(normaliseScheduleDate(arg0_item.endDate)))
            let yps = computeCustomIncrementYearsPerSec(arg0_item.speed)
            let is_range_invalid = end_cont <= start_cont + 1e-7
            let is_speed_invalid = yps <= 0

            return (
              <div
                key={arg0_item.id}
                data-scheduler-item-id={arg0_item.id}
                data-scheduler-item-type="interval"
                className={`border p-2.5 space-y-2 transition-colors ${
                  is_active
                    ? 'border-toggled/70 bg-toggled/5'
                    : (is_range_invalid || is_speed_invalid)
                      ? 'border-primary/70 bg-primary/5'
                      : 'border-border bg-background/50'
                }`}
              >
                {/* Start Date, End Date & Reorder/Remove Actions */}
                <div className="flex items-start gap-2">
                  <div className="@container flex-1 min-w-0">
                    <div className="grid grid-cols-1 @[490px]:grid-cols-2 gap-2">
                      <CompactDateFields
                        adLabel={t.timeline.ad || 'AD'}
                        bcLabel={t.timeline.bc || 'BC'}
                        date={arg0_item.startDate}
                        label={sched_t.startDate || 'Start Date'}
                        monthShortNames={month_short_names}
                        onChange={(arg0_d) => handle_update_item(arg0_item.id, (arg0_prev) => ({ ...arg0_prev, startDate: arg0_d }))}
                      />
                      <CompactDateFields
                        adLabel={t.timeline.ad || 'AD'}
                        bcLabel={t.timeline.bc || 'BC'}
                        date={arg0_item.endDate}
                        label={sched_t.endDate || 'End Date'}
                        monthShortNames={month_short_names}
                        onChange={(arg0_d) => handle_update_item(arg0_item.id, (arg0_prev) => ({ ...arg0_prev, endDate: arg0_d }))}
                      />
                    </div>
                  </div>

                  <div className="mt-5 shrink-0">
                    {reorder_controls}
                  </div>
                </div>

                {/* Speed (Days/Months/Years per sec) */}
                <CompactSpeedFields
                  daySingular={t.timeline.dayUnit || 'Day'}
                  daysPlural={sched_t.daysUnit || 'Days'}
                  monthSingular={t.timeline.monthUnit || 'Month'}
                  monthsPlural={sched_t.monthsUnit || 'Months'}
                  onChange={(arg0_spd) => handle_update_item(arg0_item.id, (arg0_prev) => ({ ...arg0_prev, speed: arg0_spd }))}
                  perSecondLabel={t.timeline.perSecond || 'per sec'}
                  speed={arg0_item.speed}
                  speedLabel={sched_t.speedLabel || 'Speed'}
                  yearSingular={t.timeline.yearUnit || 'Year'}
                  yearsPlural={sched_t.yearsUnit || 'Years'}
                />

                {/* Inline Validation Warning */}
                {(is_range_invalid || is_speed_invalid) && (
                  <div className="flex items-center gap-1.5 text-xs text-primary">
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

      {/* Import / Export Status Banner */}
      {io_notice && (
        <div
          data-scheduler-io-notice={io_notice.kind}
          className={`px-2.5 py-1.5 border-t border-border flex items-center justify-between gap-2 text-xs shrink-0 ${
            io_notice.kind === 'error'
              ? 'bg-primary/10 text-primary'
              : 'bg-toggled/10 text-toggled'
          }`}
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <Icon name={io_notice.kind === 'error' ? 'error_outline' : 'check_circle_outline'} size={14} className="shrink-0" />
            <span className="truncate">{io_notice.message}</span>
          </div>
          <button
            type="button"
            onClick={() => set_io_notice(null)}
            className="text-current opacity-70 hover:opacity-100 cursor-pointer shrink-0 p-0.5"
            aria-label={t.timeline.closeTimeline || 'Close'}
          >
            <Icon name="close" size={12} />
          </button>
        </div>
      )}

      {/* Footer Actions: Add Delay & Add Interval on left; Import JSON & Export JSON on right */}
      <div className="px-2.5 py-2 border-t border-border bg-card/90 flex flex-wrap items-center justify-between gap-1.5 shrink-0">
        <div className="flex items-center gap-1.5">
          <button
            id="dataview-playback-scheduler-add-delay-btn"
            type="button"
            onClick={handle_add_delay}
            className="inline-flex items-center gap-1.5 h-[var(--ui-control-height)] px-2.5 bg-background hover:bg-muted text-foreground border border-border rounded-none text-xs font-medium cursor-pointer transition-colors whitespace-nowrap"
          >
            <Icon name="schedule" size={14} />
            <span>{sched_t.addDelay || 'Add Delay'}</span>
          </button>
          <button
            id="dataview-playback-scheduler-add-btn"
            type="button"
            onClick={handle_add_interval}
            className="inline-flex items-center gap-1 h-[var(--ui-control-height)] px-2.5 bg-background hover:bg-muted text-foreground border border-border rounded-none text-xs font-medium cursor-pointer transition-colors whitespace-nowrap"
          >
            <Icon name="add" size={14} />
            <span>{sched_t.addInterval || sched_t.addSegment || 'Add Interval'}</span>
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <input
            ref={file_input_ref}
            id="dataview-playback-scheduler-import-input"
            type="file"
            accept=".json,application/json"
            onChange={handle_import_file_change}
            className="hidden"
          />
          <button
            id="dataview-playback-scheduler-import-btn"
            type="button"
            onClick={handle_trigger_import}
            className="inline-flex items-center gap-1.5 h-[var(--ui-control-height)] px-2.5 bg-background hover:bg-muted text-foreground border border-border rounded-none text-xs font-medium cursor-pointer transition-colors whitespace-nowrap"
          >
            <Icon name="upload_file" size={14} />
            <span>{sched_t.importJson || 'Import JSON'}</span>
          </button>
          <button
            id="dataview-playback-scheduler-export-btn"
            type="button"
            disabled={scheduler_config.items.length === 0}
            onClick={handle_export_json}
            className="inline-flex items-center gap-1.5 h-[var(--ui-control-height)] px-2.5 bg-background hover:bg-muted text-foreground border border-border rounded-none text-xs font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap"
          >
            <Icon name="download" size={14} />
            <span>{sched_t.exportJson || 'Export JSON'}</span>
          </button>
        </div>
      </div>
    </DraggableInfoPopup>
  )

  //Return statement
  return createPortal(popup, document.body)
}

export default PlaybackSchedulerWindow
