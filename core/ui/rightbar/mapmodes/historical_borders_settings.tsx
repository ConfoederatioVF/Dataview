import React from 'react'
import {
  DEFAULT_HISTORICAL_BORDERS_CONFIG,
  DEFAULT_UNIFIED_TIERS,
  HistoricalBordersConfig,
  HistoricalBordersDisplayOptions,
  isSubadminBorderDatasetId,
  normaliseBorderDatasetId,
  resolveHistoricalBordersAppearance,
} from '@framework/geopng/types.ts'
import {
  areCssColoursEqual,
  formatHexColour,
  normaliseCssColourToRgba,
} from '@framework/utils/colour_utils.ts'
import { ColorPicker } from '@ui/components/color_picker'
import { Icon } from '@ui/components/icon'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@ui/components/select'
import { Slider } from '@ui/components/slider'
import { getDefaultBorderColourForBasemap } from '@common'
import { useLocalisation } from '@localisation'

export interface HistoricalBordersSettingsProps {
  basemap?: string
  config: HistoricalBordersConfig
  displayOptions?: HistoricalBordersDisplayOptions
  onChangeConfig: React.Dispatch<React.SetStateAction<HistoricalBordersConfig>>
}

let PRESET_COLOURS = [
  { colour: '#ffffff', key: 'white' as const, label: 'White' },
  { colour: '#000000', key: 'black' as const, label: 'Black' },
  { colour: '#d4af37', key: 'yellow' as const, label: 'Yellow' },
  { colour: '#f59e0b', key: 'orange' as const, label: 'Orange' },
  { colour: '#ef4444', key: 'red' as const, label: 'Red' },
  { colour: '#06b6d4', key: 'cyan' as const, label: 'Cyan' },
  { colour: '#a08db1', key: 'mauve' as const, label: 'Mauve' },
  { colour: '#10b981', key: 'green' as const, label: 'Green' },
]

/**
 * Settings panel for Historical Borders overlay styling (stroke colour, width, and polygon fill opacity).
 *
 * @param {HistoricalBordersSettingsProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let HistoricalBordersSettings: React.FC<HistoricalBordersSettingsProps> = function (arg0_props) {
  //Convert from parameters
  let props = arg0_props
  let basemap = props.basemap
  let config = props.config
  let display_options = props.displayOptions
  let on_change_config = props.onChangeConfig

  //Declare local instance variables
  let active_subadmin_dataset = normaliseBorderDatasetId(config.dataset, 'adm_unified_borders')
  let default_stroke_color: string
  let fill_opacity: number
  let fill_opacity_range: [number, number]
  let fill_opacity_step: number
  let is_subadmin_mode = isSubadminBorderDatasetId(config.dataset)
  let resolved_appearance = resolveHistoricalBordersAppearance(display_options || config.display_options, config)
  let stroke_color: string
  let stroke_width: number
  let stroke_width_range: [number, number]
  let stroke_width_step: number
  let { t } = useLocalisation()

  //Function body
  fill_opacity_range = config.fillOpacityRange || resolved_appearance.fillOpacityRange || DEFAULT_HISTORICAL_BORDERS_CONFIG.fillOpacityRange || [0.0, 0.5]
  stroke_width_range = config.strokeWidthRange || resolved_appearance.strokeWidthRange || DEFAULT_HISTORICAL_BORDERS_CONFIG.strokeWidthRange || [0.5, 5.0]
  fill_opacity = (config.fillOpacity !== undefined)
    ? Math.min(fill_opacity_range[1], Math.max(fill_opacity_range[0], config.fillOpacity))
    : resolved_appearance.fillOpacity
  default_stroke_color = getDefaultBorderColourForBasemap(basemap, resolved_appearance.strokeColor)
  stroke_color = config.strokeColor || default_stroke_color
  stroke_width = (config.strokeWidth !== undefined)
    ? Math.min(stroke_width_range[1], Math.max(stroke_width_range[0], config.strokeWidth))
    : resolved_appearance.strokeWidth
  fill_opacity_step = config.fillOpacityStep ?? resolved_appearance.fillOpacityStep ?? 0.05
  stroke_width_step = config.strokeWidthStep ?? resolved_appearance.strokeWidthStep ?? 0.25

  //Return statement
  return (
    <div className="space-y-2 pt-1 text-xs select-none font-sans">
      {/* Subadmin Level Dropdown Selector */}
      {is_subadmin_mode && (
        <div className="space-y-1 pb-1.5 border-b border-border/40">
          <label className="text-muted-foreground block text-[11px]">
            {t.subadmin?.mode || 'Subadmin Level'}
          </label>
          <Select
            value={active_subadmin_dataset}
            onValueChange={(arg0_val: string) => {
              on_change_config((arg0_prev) => ({
                ...arg0_prev,
                dataset: normaliseBorderDatasetId(arg0_val, 'adm_unified_borders'),
                enabled: true,
              }))
            }}
          >
            <SelectTrigger className="h-7 w-full text-xs">
              <SelectValue placeholder={t.subadmin?.selectMode || 'Select subadmin level...'} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="adm_unified_borders">
                {t.subadmin?.unifiedOption || 'Unified (ADM0-ADM3)'}
              </SelectItem>
              <SelectItem value="adm1_borders">
                {t.subadmin?.adm1 || 'ADM1 (Provinces/States)'}
              </SelectItem>
              <SelectItem value="adm2_borders">
                {t.subadmin?.adm2 || 'ADM2 (Districts/Counties)'}
              </SelectItem>
              <SelectItem value="adm3_borders">
                {t.subadmin?.adm3 || 'ADM3 (Communes/Parishes)'}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
      )}

      {/* Header */}
      <div className="flex items-center justify-between gap-2 pb-1 border-b border-border/40">
        <div className="flex items-center gap-1.5 min-w-0">
          <Icon name="flag" className="text-foreground text-xs shrink-0" />
          <span className="font-semibold text-foreground truncate">{t.mapmodes.borders.appearance}</span>
        </div>
        <span className="text-[10px] px-1.5 py-0.2 bg-muted/40 text-foreground border border-border font-mono shrink-0">
          {formatHexColour(stroke_color)}
        </span>
      </div>

      {/* Stroke Colour Palette */}
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <label className="text-muted-foreground block text-[11px] shrink-0">{t.mapmodes.borders.strokeColour}</label>
          <ColorPicker
            label={t.mapmodes.borders.strokeColour}
            title={t.mapmodes.borders.colourPicker}
            triggerVariant="swatch"
            triggerClassName="w-4 h-4"
            value={stroke_color}
            presets={PRESET_COLOURS.map((arg0_c) => ({ hex: arg0_c.colour, label: t.mapmodes.borders.colours[arg0_c.key] || arg0_c.label }))}
            onChange={(arg0_next_color) => {
              let is_custom = !areCssColoursEqual(arg0_next_color, default_stroke_color)
              on_change_config((arg0_prev) => ({
                ...arg0_prev,
                hasCustomStrokeColor: is_custom,
                strokeColor: arg0_next_color,
              }))
            }}
          />
        </div>

        {/* Preset Colour Chips */}
        <div className="grid grid-cols-4 gap-1">
          {PRESET_COLOURS.map((arg0_item) => {
            let is_active = areCssColoursEqual(stroke_color, arg0_item.colour)
            let label = t.mapmodes.borders.colours[arg0_item.key] || arg0_item.label
            return (
              <button
                key={arg0_item.colour}
                type="button"
                onClick={() => {
                  let next_rgba = normaliseCssColourToRgba(arg0_item.colour)
                  let is_custom = !areCssColoursEqual(next_rgba, default_stroke_color)
                  on_change_config((arg0_prev) => ({
                    ...arg0_prev,
                    hasCustomStrokeColor: is_custom,
                    strokeColor: next_rgba,
                  }))
                }}
                className={`flex items-center gap-1.5 px-1.5 py-1 border text-[10px] font-medium cursor-pointer transition-colors ${is_active
                  ? 'border-primary bg-primary/20 text-foreground'
                  : 'border-border/60 bg-muted/20 hover:bg-muted/60 text-muted-foreground hover:text-foreground'
                  }`}
                title={label}
              >
                <span
                  className="w-2.5 h-2.5 rounded-none shrink-0 border border-border"
                  style={{ backgroundColor: arg0_item.colour }}
                />
                <span className="truncate">{label}</span>
              </button>
            )
          })}
        </div>
      </div>

      {/* Stroke Width Slider */}
      <div className="space-y-1">
        <div className="flex justify-between items-center text-[11px]">
          <span className="text-muted-foreground">{t.mapmodes.borders.strokeWidth}</span>
          <span className="font-mono text-foreground font-semibold">{stroke_width.toFixed(2)} px</span>
        </div>
        <Slider
          value={[stroke_width]}
          min={stroke_width_range[0]}
          max={stroke_width_range[1]}
          step={stroke_width_step}
          onValueChange={([arg0_val]) =>
            on_change_config((arg0_prev) => ({
              ...arg0_prev,
              strokeWidth: arg0_val,
            }))
          }
        />
      </div>

      {/* Fill Opacity Slider */}
      <div className="space-y-1">
        <div className="flex justify-between items-center text-[11px]">
          <span className="text-muted-foreground">{t.mapmodes.borders.fillOpacity}</span>
          <span className="font-mono text-foreground font-semibold">{Math.round(fill_opacity * 100)}%</span>
        </div>
        <Slider
          value={[fill_opacity]}
          min={fill_opacity_range[0]}
          max={fill_opacity_range[1]}
          step={fill_opacity_step}
          onValueChange={([arg0_val]) =>
            on_change_config((arg0_prev) => ({
              ...arg0_prev,
              fillOpacity: arg0_val,
            }))
          }
        />
      </div>

      {/* National Labels & Native Names Toggles */}
      <div className="pt-2 border-t border-border/50 space-y-1">
        <button
          type="button"
          data-atlas-toggle="national_labels"
          onClick={() =>
            on_change_config((arg0_prev) => ({
              ...arg0_prev,
              showNationalLabels: !arg0_prev.showNationalLabels,
            }))
          }
          className={`w-full h-7 px-2 flex items-center justify-between border text-[11px] cursor-pointer transition-colors ${
            config.showNationalLabels
              ? 'border-primary bg-primary/15 text-foreground font-semibold'
              : 'border-border/50 bg-muted/20 text-muted-foreground hover:text-foreground'
          }`}
        >
          <span className="flex items-center gap-1.5 min-w-0">
            <Icon name={config.showNationalLabels ? 'check_box' : 'check_box_outline_blank'} className="text-xs text-primary shrink-0" />
            <span className="truncate">{(t.mapmodes.borders as any)?.nationalLabels || 'National Labels'}</span>
          </span>
        </button>

        {config.showNationalLabels && (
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
                <span className="truncate">{(t.mapmodes.borders as any)?.prefixedNationalLabels || 'Prefixed National Labels'}</span>
              </span>
            </button>
          </div>
        )}

        <button
          type="button"
          data-atlas-toggle="native_names"
          onClick={() =>
            on_change_config((arg0_prev) => ({
              ...arg0_prev,
              showNativeNames: !arg0_prev.showNativeNames,
            }))
          }
          className={`w-full h-7 px-2 flex items-center justify-between border text-[11px] cursor-pointer transition-colors ${
            config.showNativeNames
              ? 'border-primary bg-primary/15 text-foreground font-semibold'
              : 'border-border/50 bg-muted/20 text-muted-foreground hover:text-foreground'
          }`}
        >
          <span className="flex items-center gap-1.5 min-w-0">
            <Icon name={config.showNativeNames ? 'check_box' : 'check_box_outline_blank'} className="text-xs text-primary shrink-0" />
            <span className="truncate">{(t.mapmodes.borders as any)?.nativeNames || 'Native Names'}</span>
          </span>
        </button>

        <button
          type="button"
          data-atlas-toggle="border_strokes_above"
          onClick={() =>
            on_change_config((arg0_prev) => ({
              ...arg0_prev,
              borderStrokesAboveSettlements: arg0_prev.borderStrokesAboveSettlements === false,
            }))
          }
          className={`w-full h-7 px-2 flex items-center justify-between border text-[11px] cursor-pointer transition-colors ${
            config.borderStrokesAboveSettlements !== false
              ? 'border-primary bg-primary/15 text-foreground font-semibold'
              : 'border-border/50 bg-muted/20 text-muted-foreground hover:text-foreground'
          }`}
        >
          <span className="flex items-center gap-1.5 min-w-0">
            <Icon name={config.borderStrokesAboveSettlements !== false ? 'check_box' : 'check_box_outline_blank'} className="text-xs text-primary shrink-0" />
            <span className="truncate">{(t.mapmodes.borders as any)?.strokesAboveSettlements || 'Border Strokes Above Settlements'}</span>
          </span>
        </button>
      </div>

      {/* Unified ADM0-ADM3 Tiers & Zoom Gates */}
      {config.dataset === 'adm_unified_borders' && (() => {
        let tiers = {
          ...DEFAULT_UNIFIED_TIERS,
          ...(config.unifiedTiers || {}),
        }
        let tier_rows: {
          borderCls: string
          key: 'adm0' | 'adm1' | 'adm2' | 'adm3'
          label: string
          minZKey: 'adm0MinZoom' | 'adm1MinZoom' | 'adm2MinZoom' | 'adm3MinZoom'
          visKey: 'adm0Visible' | 'adm1Visible' | 'adm2Visible' | 'adm3Visible'
        }[] = [
          {
            borderCls: 'border-b-[3px] border-solid',
            key: 'adm0',
            label: t.subadmin?.adm0Short || 'ADM0 (De Facto)',
            minZKey: 'adm0MinZoom',
            visKey: 'adm0Visible',
          },
          {
            borderCls: 'border-b-2 border-solid',
            key: 'adm1',
            label: `ADM1 (${t.subadmin?.solid || 'Solid'})`,
            minZKey: 'adm1MinZoom',
            visKey: 'adm1Visible',
          },
          {
            borderCls: 'border-b-2 border-dashed',
            key: 'adm2',
            label: `ADM2 (${t.subadmin?.dashed || 'Dashed'})`,
            minZKey: 'adm2MinZoom',
            visKey: 'adm2Visible',
          },
          {
            borderCls: 'border-b-2 border-dotted',
            key: 'adm3',
            label: `ADM3 (${t.subadmin?.dotted || 'Dotted'})`,
            minZKey: 'adm3MinZoom',
            visKey: 'adm3Visible',
          },
        ]
        return (
          <div className="pt-2 border-t border-border/50 space-y-2">
            <span className="text-[11px] font-semibold text-foreground block">
              {t.subadmin?.unifiedView || 'Unified View (ADM0-ADM3)'}
            </span>
            {tier_rows.map((arg0_row) => {
              let is_vis = tiers[arg0_row.visKey] !== false
              let min_z = tiers[arg0_row.minZKey] ?? 0
              return (
                <div key={arg0_row.key} className="space-y-1 p-1.5 border border-border/40 bg-muted/15">
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        on_change_config((arg0_prev) => {
                          let base_tiers = {
                            ...DEFAULT_UNIFIED_TIERS,
                            ...(arg0_prev.unifiedTiers || {}),
                          }
                          return {
                            ...arg0_prev,
                            unifiedTiers: {
                              ...base_tiers,
                              [arg0_row.visKey]: !is_vis,
                            },
                          }
                        })
                      }}
                      className="flex items-center gap-1.5 cursor-pointer text-[11px]"
                    >
                      <Icon name={is_vis ? 'check_box' : 'check_box_outline_blank'} className="text-xs text-primary" />
                      <span className={`w-5 ${arg0_row.borderCls} border-foreground inline-block`} />
                      <span className={is_vis ? 'text-foreground font-medium' : 'text-muted-foreground'}>{arg0_row.label}</span>
                    </button>
                    <span className="font-mono text-[10px] text-muted-foreground">z &ge; {min_z.toFixed(1).replace('.', ',')}</span>
                  </div>
                  <Slider
                    value={[min_z]}
                    min={0}
                    max={10}
                    step={0.5}
                    onValueChange={([arg0_z]) => {
                      on_change_config((arg0_prev) => {
                        let base_tiers = {
                          ...DEFAULT_UNIFIED_TIERS,
                          ...(arg0_prev.unifiedTiers || {}),
                        }
                        return {
                          ...arg0_prev,
                          unifiedTiers: {
                            ...base_tiers,
                            [arg0_row.minZKey]: arg0_z,
                          },
                        }
                      })
                    }}
                  />
                </div>
              )
            })}
          </div>
        )
      })()}
    </div>
  )
}
