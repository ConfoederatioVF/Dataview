import React, { useEffect, useState } from 'react'
import type { ProjectionType } from '@framework/geopng/types.ts'
import type { UrlCameraState } from '@framework/utils/url_state.ts'
import { Button } from '@ui/components/button'
import { Icon } from '@ui/components/icon'
import { NumberInput } from '@ui/components/number_input'
import { OnOffToggle } from '@ui/components/on_off_toggle'
import { Slider } from '@ui/components/slider'
import {
  applyLiveMapCameraPatch,
  getLatestMapCameraSnapshot,
  getMapPositionLocked,
  setMapPositionLocked,
  subscribeMapCamera,
  subscribeMapPositionLock,
  triggerLiveMapViewReset,
} from '@ui/map/use_map_view_state'
import { useLocalisation } from '@localisation'

export interface AdjustPositionControlsProps {
  onResetView?: () => void
  projection?: ProjectionType
  scrollable?: boolean
}

export interface FineTunePositionSectionProps {
  onResetView?: () => void
  projection?: ProjectionType
}

interface PositionAxisSpec {
  decimals: number
  key: keyof UrlCameraState
  label: string
  max: number
  min: number
  sliderStep: number
  step: number
  suffix?: string
}

/**
 * Formats a camera coordinate/angle cleanly without floating-point noise.
 *
 * @param {number} arg0_val
 * @param {number} arg1_decimals
 *
 * @returns {number}
 */
function roundAxisValue (arg0_val: number, arg1_decimals: number): number {
  //Convert from parameters
  let decimals = arg1_decimals
  let val = arg0_val

  //Guard clauses
  if (!Number.isFinite(val))
    return 0

  //Declare local instance variables
  let rounded = Number(val.toFixed(decimals))

  //Return statement
  return rounded === 0 ? 0 : rounded
}


/**
 * Shared Adjust Position controls body providing Lock Position, synced sliders/numeric inputs
 * for Longitude, Latitude, Zoom, Bearing, and Pitch, and the Reset View action.
 *
 * @param {AdjustPositionControlsProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let AdjustPositionControls: React.FC<AdjustPositionControlsProps> = function (
  arg0_props: AdjustPositionControlsProps
): React.ReactElement {
  //Convert from parameters
  let on_reset_view = arg0_props.onResetView
  let projection_prop = arg0_props.projection
  let scrollable = Boolean(arg0_props.scrollable)

  //Declare local instance variables
  let [is_locked, set_is_locked] = useState<boolean>(() => getMapPositionLocked())
  let [snapshot, set_snapshot] = useState(() => getLatestMapCameraSnapshot())
  let { t } = useLocalisation()

  let effective_projection: ProjectionType = projection_prop || snapshot.projection || 'Mercator'
  let is_orbit_proj = effective_projection === 'EqualEarth' || effective_projection === 'Equirectangular'
  let lat_bound = is_orbit_proj ? 90 : 85
  let lock_label = t.infoPanel.lockPosition || 'Lock Position'
  let lock_tooltip = is_locked
    ? (t.infoPanel.unlockPosition || 'Unlock Position')
    : lock_label
  let reset_tooltip = is_locked
    ? (t.infoPanel.positionLockedHint || 'Unlock position to adjust or reset view')
    : (t.hud.resetView || 'Reset Map View (Centre & Zoom)')
  let zoom_max = is_orbit_proj ? 10 : 18
  let zoom_min = is_orbit_proj ? 0.2 : 0

  let axes: PositionAxisSpec[] = [
    {
      decimals: 4,
      key: 'lng',
      label: t.infoPanel.longitude || 'Longitude',
      max: 180,
      min: -180,
      sliderStep: 0.1,
      step: 0.1,
      suffix: '°',
    },
    {
      decimals: 4,
      key: 'lat',
      label: t.infoPanel.latitude || 'Latitude',
      max: lat_bound,
      min: -lat_bound,
      sliderStep: 0.1,
      step: 0.1,
      suffix: '°',
    },
    {
      decimals: 2,
      key: 'zoom',
      label: t.infoPanel.zoom || 'Zoom',
      max: zoom_max,
      min: zoom_min,
      sliderStep: 0.05,
      step: 0.1,
    },
    {
      decimals: 2,
      key: 'bearing',
      label: t.infoPanel.bearing || 'Bearing',
      max: 180,
      min: -180,
      sliderStep: 0.5,
      step: 1,
      suffix: '°',
    },
    {
      decimals: 2,
      key: 'pitch',
      label: t.infoPanel.pitch || 'Pitch',
      max: 85,
      min: 0,
      sliderStep: 0.5,
      step: 1,
      suffix: '°',
    },
  ]

  //Function body
  useEffect(() => {
    let unsub_cam = subscribeMapCamera((arg0_next) => {
      set_snapshot({
        camera: { ...arg0_next.camera },
        projection: arg0_next.projection,
      })
    })
    let unsub_lock = subscribeMapPositionLock((arg0_next_locked) => {
      set_is_locked(arg0_next_locked)
    })
    return () => {
      unsub_cam()
      unsub_lock()
    }
  }, [])

  let commitAxisValue = function (arg0_axis: PositionAxisSpec, arg1_value: number): void {
    if (is_locked || !Number.isFinite(arg1_value))
      return
    let clamped = Math.max(arg0_axis.min, Math.min(arg0_axis.max, arg1_value))
    applyLiveMapCameraPatch({ [arg0_axis.key]: clamped })
  }

  let handleResetView = function (): void {
    if (is_locked)
      return
    if (on_reset_view)
      on_reset_view()
    else
      triggerLiveMapViewReset()
  }

  let lock_row = (
    <div
      data-lock-position-row="true"
      className={scrollable
        ? 'flex items-center justify-between gap-2 px-2.5 py-2 border-b border-border bg-card/90 shrink-0 text-[var(--body-font-size)]'
        : 'flex items-center justify-between gap-2 pb-2 border-b border-border/60'}
    >
      <div className="flex items-center gap-1.5 min-w-0 font-medium text-foreground">
        <Icon
          name={is_locked ? 'lock' : 'lock_open'}
          size={14}
          className="text-primary shrink-0"
        />
        <span className="truncate">{lock_label}</span>
      </div>
      <OnOffToggle
        checked={is_locked}
        dataTestAttr="data-lock-position-toggle"
        ariaLabel={lock_tooltip}
        title={lock_tooltip}
        onToggle={(arg0_next) => setMapPositionLocked(arg0_next)}
      />
    </div>
  )

  let axes_elements = axes.map((arg0_axis) => {
    let raw_val = snapshot.camera[arg0_axis.key]
    let clamped_val = (typeof raw_val === 'number' && Number.isFinite(raw_val))
      ? Math.max(arg0_axis.min, Math.min(arg0_axis.max, raw_val))
      : 0
    let display_num = roundAxisValue(clamped_val, arg0_axis.decimals)

    return (
      <div
        key={arg0_axis.key}
        data-fine-tune-field={arg0_axis.key}
        className="space-y-1"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-muted-foreground truncate">{arg0_axis.label}</span>
          <NumberInput
            compact
            disabled={is_locked}
            aria-label={arg0_axis.label}
            min={arg0_axis.min}
            max={arg0_axis.max}
            step={arg0_axis.step}
            precision={arg0_axis.decimals}
            suffix={arg0_axis.suffix}
            value={display_num}
            onChange={(arg0_raw: string) => {
              let parsed = parseFloat(String(arg0_raw).replace(/,/g, '.'))
              if (Number.isFinite(parsed))
                commitAxisValue(arg0_axis, parsed)
            }}
            containerClassName="w-28 h-[var(--ui-control-height)] shrink-0"
            className="text-right tabular-nums"
          />
        </div>
        <Slider
          disabled={is_locked}
          aria-label={`${arg0_axis.label} slider`}
          min={arg0_axis.min}
          max={arg0_axis.max}
          step={arg0_axis.sliderStep}
          value={[clamped_val]}
          onValueChange={(arg0_vals: number[]) => {
            if (arg0_vals.length > 0)
              commitAxisValue(arg0_axis, arg0_vals[0])
          }}
        />
      </div>
    )
  })

  let reset_button = (
    <Button
      type="button"
      variant="outline"
      data-adjust-position-reset-view="true"
      disabled={is_locked}
      onClick={handleResetView}
      title={reset_tooltip}
      className="w-full h-[var(--ui-control-height)] rounded-none border-border bg-background/80 hover:bg-muted text-[var(--body-font-size)] text-foreground gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
    >
      <Icon name="restart_alt" size={14} className="shrink-0" />
      <span>{t.infoPanel.resetView || 'Reset View'}</span>
    </Button>
  )

  if (scrollable) {
    //Return statement
    return (
      <div
        data-fine-tune-body="true"
        className="flex-1 flex flex-col min-h-0 bg-card text-[var(--body-font-size)]"
      >
        {lock_row}
        <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar p-2.5 space-y-2.5">
          {axes_elements}
        </div>
        <div className="px-2.5 py-2 border-t border-border bg-card/90 shrink-0">
          {reset_button}
        </div>
      </div>
    )
  }

  //Return statement
  return (
    <div
      data-fine-tune-body="true"
      className="p-2.5 space-y-2.5 border-t border-border text-[var(--body-font-size)]"
    >
      {lock_row}
      {axes_elements}
      <div className="pt-2 border-t border-border/60">
        {reset_button}
      </div>
    </div>
  )
}


/**
 * Collapsible Adjust Position dropdown providing position locking, synced sliders and numeric textboxes
 * for exact Longitude, Latitude, Zoom, Bearing, and Pitch control across all projections, and Reset View.
 *
 * @param {FineTunePositionSectionProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let FineTunePositionSection: React.FC<FineTunePositionSectionProps> = function (
  arg0_props: FineTunePositionSectionProps
): React.ReactElement {
  //Convert from parameters
  let on_reset_view = arg0_props.onResetView
  let projection_prop = arg0_props.projection

  //Declare local instance variables
  let [is_locked, set_is_locked] = useState<boolean>(() => getMapPositionLocked())
  let [is_open, set_is_open] = useState<boolean>(false)
  let { t } = useLocalisation()

  //Function body
  useEffect(() => {
    let unsub = subscribeMapPositionLock((arg0_next_locked) => {
      set_is_locked(arg0_next_locked)
    })
    return () => {
      unsub()
    }
  }, [])

  //Return statement
  return (
    <div
      data-fine-tune-position="true"
      className="border border-border bg-background/60 rounded-none"
    >
      <button
        type="button"
        data-fine-tune-toggle="true"
        aria-expanded={is_open}
        onClick={() => set_is_open((arg0_prev) => !arg0_prev)}
        className="w-full h-8 px-2.5 flex items-center justify-between text-[var(--body-font-size)] font-bold text-foreground bg-muted/40 hover:bg-muted/70 transition-colors cursor-pointer select-none"
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <Icon name="my_location" size={14} className="text-foreground shrink-0" />
          <span className="truncate">{t.infoPanel.fineTunePosition || 'Adjust Position'}</span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {is_locked && (
            <Icon
              name="lock"
              size={13}
              className="text-primary shrink-0"
              aria-hidden="true"
            />
          )}
          <Icon
            name={is_open ? 'expand_less' : 'expand_more'}
            className="text-muted-foreground shrink-0"
          />
        </div>
      </button>

      {is_open && (
        <AdjustPositionControls
          onResetView={on_reset_view}
          projection={projection_prop}
          scrollable={false}
        />
      )}
    </div>
  )
}

export default FineTunePositionSection
