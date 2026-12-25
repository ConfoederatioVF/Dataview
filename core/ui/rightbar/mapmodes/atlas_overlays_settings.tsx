/**
 * Settings subpanel for the shared Atlas Overlays mapmode (Border Strokes Above Settlements,
 * National Labels with optional Prefixed National Labels, and Native Names), presented in
 * alphabetical order by display label.
 *
 * @module core/ui/rightbar/mapmodes/atlas_overlays_settings
 */

import React from 'react'
import { HistoricalBordersConfig } from '@framework/geopng/types.ts'
import { Icon } from '@ui/components/icon'
import { useLocalisation } from '@localisation'

export interface AtlasOverlaysSettingsProps {
  config: HistoricalBordersConfig
  onChangeConfig: React.Dispatch<React.SetStateAction<HistoricalBordersConfig>>
}

interface AtlasOverlayToggleOption {
  active: boolean
  id: 'border_strokes_above' | 'national_labels' | 'native_names'
  label: string
  onToggle: () => void
}


/**
 * Alphabetised checkbox toggle list for cartographic overlays shared across all Atlas border mapmodes.
 *
 * @param {AtlasOverlaysSettingsProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let AtlasOverlaysSettings: React.FC<AtlasOverlaysSettingsProps> = function (arg0_props) {
  //Convert from parameters
  let config = arg0_props.config
  let on_change_config = arg0_props.onChangeConfig

  //Declare local instance variables
  let all_options: AtlasOverlayToggleOption[]
  let borders_t: Record<string, any>
  let { locale, t } = useLocalisation()

  //Function body
  borders_t = t.mapmodes.borders || {}
  all_options = [
    {
      active: config.borderStrokesAboveSettlements !== false,
      id: 'border_strokes_above',
      label: borders_t.strokesAboveSettlements || 'Border Strokes Above Settlements',
      onToggle: () =>
        on_change_config((arg0_prev) => ({
          ...arg0_prev,
          borderStrokesAboveSettlements: arg0_prev.borderStrokesAboveSettlements === false,
        })),
    },
    {
      active: Boolean(config.showNationalLabels),
      id: 'national_labels',
      label: borders_t.nationalLabels || 'National Labels',
      onToggle: () =>
        on_change_config((arg0_prev) => ({
          ...arg0_prev,
          showNationalLabels: !arg0_prev.showNationalLabels,
        })),
    },
    {
      active: Boolean(config.showNativeNames),
      id: 'native_names',
      label: borders_t.nativeNames || 'Native Names',
      onToggle: () =>
        on_change_config((arg0_prev) => ({
          ...arg0_prev,
          showNativeNames: !arg0_prev.showNativeNames,
        })),
    },
  ]
  all_options.sort((arg0_a, arg1_b) => arg0_a.label.localeCompare(arg1_b.label, locale || 'en-GB'))

  //Return statement
  return (
    <div className="space-y-1 pt-0.5 text-xs select-none font-sans" data-atlas-overlays-settings="true">
      {all_options.map((arg0_opt) => (
        <React.Fragment key={arg0_opt.id}>
          <button
            type="button"
            data-atlas-toggle={arg0_opt.id}
            onClick={arg0_opt.onToggle}
            className={`w-full h-7 px-2 flex items-center justify-between border text-[11px] cursor-pointer transition-colors ${
              arg0_opt.active
                ? 'border-primary bg-primary/15 text-foreground font-semibold'
                : 'border-border/50 bg-muted/20 text-muted-foreground hover:text-foreground'
            }`}
          >
            <span className="flex items-center gap-1.5 min-w-0">
              <Icon name={arg0_opt.active ? 'check_box' : 'check_box_outline_blank'} className="text-xs text-primary shrink-0" />
              <span className="truncate">{arg0_opt.label}</span>
            </span>
          </button>

          {arg0_opt.id === 'national_labels' && config.showNationalLabels && (
            <div className="pl-2.5 border-l-2 border-border/60">
              <button
                type="button"
                data-atlas-toggle="prefixed_national_labels"
                onClick={() =>
                  on_change_config((arg0_prev) => ({
                    ...arg0_prev,
                    prefixedNationalLabels: !arg0_prev.prefixedNationalLabels,
                  }))
                }
                className={`w-full h-7 px-2 flex items-center justify-between border text-[11px] cursor-pointer transition-colors ${
                  config.prefixedNationalLabels
                    ? 'border-primary bg-primary/15 text-foreground font-semibold'
                    : 'border-border/50 bg-muted/20 text-muted-foreground hover:text-foreground'
                }`}
              >
                <span className="flex items-center gap-1.5 min-w-0">
                  <Icon name={config.prefixedNationalLabels ? 'check_box' : 'check_box_outline_blank'} className="text-xs text-primary shrink-0" />
                  <span className="truncate">{borders_t.prefixedNationalLabels || 'Prefixed National Labels'}</span>
                </span>
              </button>
            </div>
          )}
        </React.Fragment>
      ))}
    </div>
  )
}
