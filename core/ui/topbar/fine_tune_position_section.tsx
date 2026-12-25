import React, { useEffect, useState } from 'react'
import type { ProjectionType } from '@framework/geopng/types.ts'
import type { UrlCameraState } from '@framework/utils/url_state.ts'
import { Icon } from '@ui/components/icon'
import { NumberInput } from '@ui/components/number_input'
import { Slider } from '@ui/components/slider'
import {
  applyLiveMapCameraPatch,
  getLatestMapCameraSnapshot,
  subscribeMapCamera,
} from '@ui/map/use_map_view_state'
import { useLocalisation } from '@localisation'

export interface FineTunePositionSectionProps {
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
 * Collapsible Fine-tune Position dropdown providing synced sliders and numeric textboxes
 * for exact Longitude, Latitude, Zoom, Bearing, and Pitch control across all projections.
 *
 * @param {FineTunePositionSectionProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let FineTunePositionSection: React.FC<FineTunePositionSectionProps> = function (
  arg0_props: FineTunePositionSectionProps
): React.ReactElement {
  //Convert from parameters
  let projection_prop = arg0_props.projection

  //Declare local instance variables
  let [is_open, set_is_open] = useState<boolean>(false)
  let [snapshot, set_snapshot] = useState(() => getLatestMapCameraSnapshot())
  let { t } = useLocalisation()

  let effective_projection: ProjectionType = projection_prop || snapshot.projection || 'Mercator'
  let is_orbit_proj = effective_projection === 'EqualEarth' || effective_projection === 'Equirectangular'
  let lat_bound = is_orbit_proj ? 90 : 85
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
    let unsub = subscribeMapCamera((arg0_next) => {
      set_snapshot({
        camera: { ...arg0_next.camera },
        projection: arg0_next.projection,
      })
    })
    return () => {
      unsub()
    }
  }, [])

  let commitAxisValue = function (arg0_axis: PositionAxisSpec, arg1_value: number): void {
    if (!Number.isFinite(arg1_value))
      return
    let clamped = Math.max(arg0_axis.min, Math.min(arg0_axis.max, arg1_value))
    applyLiveMapCameraPatch({ [arg0_axis.key]: clamped })
  }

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
          <Icon name="my_location" size={14} className="text-primary shrink-0" />
          <span className="truncate">{t.infoPanel.fineTunePosition || 'Fine-tune Position'}</span>
        </div>
        <Icon
          name={is_open ? 'expand_less' : 'expand_more'}
          className="text-muted-foreground shrink-0"
        />
      </button>

      {is_open && (
        <div
          data-fine-tune-body="true"
          className="p-2.5 space-y-2.5 border-t border-border text-[var(--body-font-size)]"
        >
          {axes.map((arg0_axis) => {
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
                    containerClassName="w-24 h-[var(--ui-control-height)] shrink-0"
                    className="text-right tabular-nums"
                  />
                </div>
                <Slider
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
          })}
        </div>
      )}
    </div>
  )
}

export default FineTunePositionSection
