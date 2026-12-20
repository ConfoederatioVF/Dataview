/**
 * Compact inline settings subpanel rendered inside `MapmodesTray` under Analysis -> Overlay Graph.
 *
 * @module core/ui/rightbar/mapmodes/overlay_graph_settings
 */

import React from 'react'
import type {
  OverlayGraphBorderMode,
  OverlayGraphConfig,
} from '@framework/geopng/types.ts'
import { Icon } from '@ui/components/icon'
import { NumberInput } from '@ui/components/number_input'
import { useLocalisation } from '@localisation'

export interface OverlayGraphSettingsProps {
  onOpenAppearance: () => void
  overlayGraphConfig: OverlayGraphConfig
  setOverlayGraphConfig: React.Dispatch<React.SetStateAction<OverlayGraphConfig>>
}


/**
 * Inline MapmodesTray Analysis settings for the Overlay Graph mode.
 *
 * @param {OverlayGraphSettingsProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export function OverlayGraphSettings (arg0_props: OverlayGraphSettingsProps): React.ReactElement {
  //Convert from parameters
  let config = arg0_props.overlayGraphConfig
  let on_open_appearance = arg0_props.onOpenAppearance
  let set_config = arg0_props.setOverlayGraphConfig

  //Declare local instance variables
  let active_btn_class = 'bg-primary text-primary-foreground border-primary font-bold'
  let inactive_btn_class = 'bg-background hover:bg-muted text-muted-foreground hover:text-foreground border-border'
  let { t } = useLocalisation()
  let og_t = t.overlayGraph!

  //Function body
  let updateCount = (arg0_key: 'ne' | 'nw' | 'se' | 'sw', arg1_raw: string) => {
    let val = parseInt(arg1_raw, 10)
    if (!Number.isFinite(val))
      return
    let clamped = Math.max(1, Math.min(50, val))
    set_config((arg0_prev) => ({
      ...arg0_prev,
      counts: {
        ...arg0_prev.counts,
        [arg0_key]: clamped,
      },
    }))
  }

  //Return statement
  return (
    <div className="w-full space-y-2 animate-in fade-in-0 duration-100 font-sans">
      {/* Border Mode Toggle (De facto / De jure — Red active selection matching Dataview UI) */}
      <div className="space-y-1">
        <div className="flex items-center justify-between text-xs">
          <span className="text-muted-foreground">{og_t.borderMode}</span>
          <span className="text-[11px] text-muted-foreground/80">{og_t.militaryExcludedNote}</span>
        </div>
        <div className="grid grid-cols-2 gap-1">
          {(['defacto', 'dejure'] as OverlayGraphBorderMode[]).map((arg0_bm) => {
            let active = config.borderMode === arg0_bm
            return (
              <button
                key={arg0_bm}
                type="button"
                data-flat-control={active ? undefined : 'true'}
                onClick={() => set_config((arg0_prev) => ({ ...arg0_prev, borderMode: arg0_bm }))}
                className={`h-6 px-2 inline-flex items-center justify-center text-xs leading-none border rounded-none cursor-pointer transition-colors ${
                  active ? active_btn_class : inactive_btn_class
                }`}
              >
                {arg0_bm === 'defacto' ? og_t.bordersDefacto : og_t.bordersDejure}
              </button>
            )
          })}
        </div>
      </div>

      {/* Top-N Counts (2x2) */}
      <div className="grid grid-cols-2 gap-1">
        {([
          { key: 'nw' as const, label: og_t.chartNwCount },
          { key: 'ne' as const, label: og_t.chartNeCount },
          { key: 'sw' as const, label: og_t.chartSwCount },
          { key: 'se' as const, label: og_t.chartSeCount },
        ]).map((arg0_item) => (
          <div key={arg0_item.key} className="flex items-center justify-between gap-1 bg-background/50 border border-border/60 px-1.5 py-0.5">
            <span className="text-xs text-muted-foreground whitespace-nowrap">{arg0_item.label}</span>
            <NumberInput
              compact
              min={1}
              max={50}
              step={1}
              precision={0}
              value={config.counts[arg0_item.key]}
              onChange={(arg0_v) => updateCount(arg0_item.key, arg0_v)}
              containerClassName="w-16 h-6 shrink-0"
              className="font-bold text-center text-xs tabular-nums"
            />
          </div>
        ))}
      </div>

      {/* Lock into Place + Open Appearance Panel */}
      <div className="flex items-center justify-between gap-2 pt-1 border-t border-border/50">
        <div className="flex items-center gap-1.5">
          <span className="text-xs text-foreground font-medium">{og_t.lockPosition}</span>
          <button
            type="button"
            role="switch"
            aria-checked={config.locked}
            data-flat-control={config.locked ? undefined : 'true'}
            onClick={() =>
              set_config((arg0_prev) => ({ ...arg0_prev, locked: !arg0_prev.locked }))
            }
            className={`h-6 min-w-[42px] px-2 inline-flex items-center justify-center text-xs leading-none font-bold uppercase rounded-none border cursor-pointer transition-colors ${
              config.locked
                ? 'bg-[var(--toggled-on-colour)] text-white border-[var(--toggled-on-colour)] hover:brightness-110'
                : inactive_btn_class
            }`}
          >
            {config.locked ? t.mapmodes.on : t.mapmodes.off}
          </button>
        </div>
        <button
          type="button"
          onClick={on_open_appearance}
          className="h-6 px-2 inline-flex items-center gap-1 text-xs font-bold bg-primary text-primary-foreground border border-primary hover:opacity-90 rounded-none cursor-pointer transition-opacity"
        >
          <Icon name="tune" className="text-xs" />
          <span>{og_t.openAppearance}</span>
        </button>
      </div>

      <p className="text-[11px] text-muted-foreground/80 leading-tight">
        {og_t.rightClickHint}
      </p>
    </div>
  )
}

export default OverlayGraphSettings
