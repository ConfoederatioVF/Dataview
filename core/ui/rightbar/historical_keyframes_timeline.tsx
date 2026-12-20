import React from 'react'
import type { HistoricalBorderKeyframe } from '@server/AtlasBordersService'
import { Icon } from '@ui/components/icon'
import { UfDate } from '@framework/utils/uf_date'
import { useLocalisation } from '@localisation'

export interface HistoricalKeyframesTimelineProps {
  currentYear: number
  keyframes: HistoricalBorderKeyframe[]
  onJumpToYear?: (arg0_year: number) => void
}

/**
 * Historical keyframes timeline strip for inspecting and scrubbing country borders through history.
 *
 * @param {HistoricalKeyframesTimelineProps} arg0_props
 *
 * @returns {React.ReactElement | null}
 */
export let HistoricalKeyframesTimeline: React.FC<HistoricalKeyframesTimelineProps> = function (arg0_props) {
  //Convert from parameters
  let props = arg0_props
  let current_year = props.currentYear
  let keyframes = props.keyframes
  let on_jump = props.onJumpToYear

  //Declare local instance variables
  let format: ReturnType<typeof useLocalisation>['format']
  let keyframes_count: number
  let localisation: ReturnType<typeof useLocalisation>
  let t: ReturnType<typeof useLocalisation>['t']

  //Function body
  localisation = useLocalisation()
  format = localisation.format
  t = localisation.t

  //Guard clauses
  if (!keyframes || keyframes.length === 0)
    return null

  keyframes_count = keyframes.length

  //Return statement
  return (
    <div className="flex items-center gap-2 px-[var(--padding)] py-1 bg-card/90 border-b border-border text-xs shrink-0 select-none overflow-x-auto custom-scrollbar">
      <div className="flex items-center gap-1 text-[11px] font-semibold text-foreground shrink-0">
        <Icon name="history" className="text-foreground text-xs" />
        <span>{format(t.analytics.keyframesCount, keyframes_count)}</span>
      </div>

      <div className="flex items-center gap-1 min-w-0">
        {keyframes.map((arg0_kf: HistoricalBorderKeyframe, arg1_idx: number) => {
          let kf = arg0_kf
          let is_active = Math.abs(kf.year - current_year) <= 1
          let label = kf.label || UfDate.formatYear(kf.year, localisation.locale)

          return (
            <button
              key={`${kf.year}-${arg1_idx}`}
              type="button"
              onClick={() => {
                if (on_jump)
                  on_jump(kf.year)
              }}
              className={`px-1.5 py-0.5 rounded-none text-[10px] font-mono transition-colors cursor-pointer shrink-0 border ${
                is_active
                  ? 'bg-red-600 text-white font-bold border-red-500 shadow-sm'
                  : 'bg-card/70 hover:bg-card text-muted-foreground hover:text-foreground border-border/50 hover:border-red-500/40'
              }`}
              title={kf.date || format(t.analytics.jumpToKeyframe, label)}
            >
              {label}
            </button>
          )
        })}
      </div>
    </div>
  )
}
