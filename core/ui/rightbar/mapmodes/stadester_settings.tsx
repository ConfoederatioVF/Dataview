import React, { useState } from 'react'
import { StadesterConfig, StadesterDatasetId } from '@framework/geopng/types.ts'
import { REGION_DEFAULT_GRADIENT } from '@framework/stadester/stadester_colours.ts'
import {
  getAvailableStadesterVersions,
  resolveDefaultStadesterDataset,
  resolveStadesterVersionLabel,
} from '@framework/stadester/stadester_versions.ts'
import { ParsedDataLayer } from '@server/layer_parser'
import { STADESTER_CONFIG } from '@common'
import {
  areCssColoursEqual,
  formatHexColour,
  normaliseCssColourToRgba,
  parseCssColour,
} from '@framework/utils/colour_utils.ts'
import { ColorPicker } from '@ui/components/color_picker'
import { Icon } from '@ui/components/icon'
import { NumberInput } from '@ui/components/number_input'
import { OnOffToggle } from '@ui/components/on_off_toggle'
import { Slider } from '@ui/components/slider'
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '@ui/components/select'
import { useLocalisation } from '@localisation'
import { D3ColorPaletteSelector } from '@ui/leftbar/d3_color_palette_selector'

export interface StadesterSettingsProps {
  cityCount?: number
  config: StadesterConfig
  layer?: ParsedDataLayer
  onChangeConfig: React.Dispatch<React.SetStateAction<StadesterConfig>>
}

let LABEL_BG_PRESETS = [
  { hex: '#000000', key: 'black', label: 'Black' },
  { hex: '#ffffff', key: 'white', label: 'White' },
]

let MIN_POP_PRESETS = [
  { label: 'All', value: 0 },
  { label: '5k+', value: 5000 },
  { label: '10k+', value: 10000 },
  { label: '50k+', value: 50000 },
  { label: '100k+', value: 100000 },
  { label: '500k+', value: 500000 },
  { label: '1M+', value: 1000000 },
]

let MAX_CITIES_PRESETS = [
  { label: '500', value: 500 },
  { label: '1,000', value: 1000 },
  { label: '2,000', value: 2000 },
  { label: '4,000', value: 4000 },
  { label: '8,000', value: 8000 },
  { label: 'All', value: 0 },
]

/**
 * Settings panel for the Stadestér Historical Cities mapmode.
 *
 * @param {StadesterSettingsProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let StadesterSettings: React.FC<StadesterSettingsProps> = function (arg0_props) {
  //Convert from parameters
  let props = arg0_props
  let config = props.config
  let layer = props.layer
  let on_change_config = props.onChangeConfig

  //Declare local instance variables
  let active_btn_class = 'bg-primary text-primary-foreground border-primary'
  let available_versions = getAvailableStadesterVersions(layer || STADESTER_CONFIG?.stadester)
  let bubble_size = config.bubbleSize
  let chip_btn_base = 'h-[22px] px-1 inline-flex items-center justify-center text-xs leading-none font-light tabular-nums rounded-none border whitespace-nowrap transition-colors cursor-pointer'
  let color_mode = config.colorMode
  let dataset = resolveDefaultStadesterDataset(layer || STADESTER_CONFIG?.stadester, config.dataset)
  let heuristic_culling = (config.heuristicCulling !== undefined) ? Boolean(config.heuristicCulling) : true
  let inactive_btn_class = 'bg-background hover:bg-muted text-muted-foreground hover:text-foreground border-border'
  let label_alignment = config.labelAlignment === 'center' || config.labelAlignment === 'right' ? config.labelAlignment : 'left'
  let label_bg_color = config.labelBackgroundColor || '#000000'
  let label_country_ratio = (config.labelCountryRatio !== undefined && Number.isFinite(config.labelCountryRatio))
    ? Math.max(0.45, Math.min(1.0, config.labelCountryRatio))
    : 0.75
  let label_cull_strength = (config.labelCullStrength !== undefined && Number.isFinite(config.labelCullStrength))
    ? Math.max(0, Math.min(2.0, config.labelCullStrength))
    : (heuristic_culling ? 1.0 : 0)
  let label_font_size = (config.labelFontSize !== undefined && Number.isFinite(config.labelFontSize)) ? config.labelFontSize : 1.0
  let label_force_middle = config.labelForceMiddle !== false
  let label_halo = Boolean(config.labelHalo)
  let label_opacity = (config.labelOpacity !== undefined && Number.isFinite(config.labelOpacity)) ? config.labelOpacity : 1.0
  let large_city_contrast = (config.largeCityContrast !== undefined) ? config.largeCityContrast : 1.0
  let max_cities = config.maxCities
  let min_pop = config.minPop
  let segmented_btn_base = 'h-6 px-1.5 inline-flex items-center justify-center text-xs leading-none font-medium rounded-none border whitespace-nowrap truncate transition-colors cursor-pointer'
  let [show_label_settings, set_show_label_settings] = useState<boolean>(false)
  let show_labels = config.showLabels
  let { locale, t } = useLocalisation()

  let is_all_max = max_cities <= 0
  let is_capital_constant = config.capitalColorMode === 'constant'
  let is_circle_filled = config.filled !== false && !config.halo
  let is_circle_outline = Boolean(config.halo || config.filled === false)
  let is_region_mode = color_mode === 'region' || color_mode === 'continent'
  let is_show_capital_underlines = config.showCapitalUnderlines !== false
  let is_show_capitals = config.showCapitals !== false
  let active_palette = is_region_mode
    ? (config.regionPalette || 'Default')
    : (color_mode === 'population' ? (config.populationPalette || 'Plasma') : (config.growthPalette || 'Rainbow'))

  //Function body
  //Return statement
  return (
    <div className="space-y-2.5 pt-1 text-xs">
      {/* Status header */}
      <div className="flex items-center justify-between gap-2 pb-1 border-b border-border/40">
        <div className="flex items-center gap-1.5 min-w-0">
          <Icon name="location_city" className="text-primary text-xs shrink-0" />
          <span className="text-xs font-semibold text-foreground truncate">{t.mapmodes.stadester.title}</span>
        </div>
      </div>

      {/* Dataset Version Selector */}
      <div className="space-y-1">
        <label className="text-muted-foreground block text-xs">{t.mapmodes.stadester.datasetVersion}</label>
        <Select
          value={dataset}
          onValueChange={(arg0_val: any) =>
            on_change_config((arg0_prev) => ({
              ...arg0_prev,
              dataset: arg0_val as StadesterDatasetId,
            }))
          }
        >
          <SelectTrigger className="h-7 w-full text-xs">
            <SelectValue placeholder={t.mapmodes.stadester.selectDataset} />
          </SelectTrigger>
          <SelectContent>
            {available_versions.map((arg0_ver) => (
              <SelectItem key={arg0_ver.id} value={arg0_ver.id}>
                {resolveStadesterVersionLabel(arg0_ver.id, available_versions, locale)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Circle Rendering Style: Outline vs Fill */}
      <div className="space-y-1">
        <label className="text-muted-foreground block text-xs">{t.mapmodes.stadester.circleStyle}</label>
        <div className="grid grid-cols-2 gap-1">
          <button
            type="button"
            data-flat-control={is_circle_filled ? undefined : 'true'}
            onClick={() =>
              on_change_config((arg0_prev) => ({
                ...arg0_prev,
                filled: true,
                halo: false,
              }))
            }
            className={`${segmented_btn_base} ${is_circle_filled ? active_btn_class : inactive_btn_class}`}
          >
            {t.mapmodes.stadester.fill}
          </button>
          <button
            type="button"
            data-flat-control={is_circle_outline ? undefined : 'true'}
            onClick={() =>
              on_change_config((arg0_prev) => ({
                ...arg0_prev,
                filled: false,
                halo: true,
              }))
            }
            className={`${segmented_btn_base} ${is_circle_outline ? active_btn_class : inactive_btn_class}`}
          >
            {t.mapmodes.stadester.outline}
          </button>
        </div>
      </div>

      {/* Circle Transparency / Opacity Slider */}
      <div className="space-y-1.5">
        <div className="flex justify-between items-center gap-2 text-xs">
          <span className="text-muted-foreground">{t.mapmodes.stadester.circleOpacity || 'Circle Opacity'}</span>
          <span className="tabular-nums font-bold text-xs text-foreground shrink-0">
            {Math.round(((config.opacity !== undefined) ? config.opacity : 0.7) * 100)}%
          </span>
        </div>
        <Slider
          value={[((config.opacity !== undefined) ? config.opacity : 0.7) * 100]}
          min={10}
          max={100}
          step={5}
          onValueChange={(arg0_val: any) =>
            on_change_config((arg0_prev) => ({
              ...arg0_prev,
              opacity: arg0_val[0] / 100,
            }))
          }
          className="cursor-pointer"
        />
      </div>

      {/* Colour Mode Selector */}
      <div className="space-y-1">
        <label className="text-muted-foreground block text-xs">{t.mapmodes.stadester.colorMode}</label>
        <div className="grid grid-cols-3 gap-1">
          <button
            type="button"
            data-flat-control={color_mode === 'growth' ? undefined : 'true'}
            onClick={() =>
              on_change_config((arg0_prev) => ({
                ...arg0_prev,
                colorMode: 'growth',
              }))
            }
            className={`${segmented_btn_base} ${color_mode === 'growth' ? active_btn_class : inactive_btn_class}`}
          >
            {t.mapmodes.stadester.growthRate || 'Growth Rate'}
          </button>
          <button
            type="button"
            data-flat-control={color_mode === 'population' ? undefined : 'true'}
            onClick={() =>
              on_change_config((arg0_prev) => ({
                ...arg0_prev,
                colorMode: 'population',
              }))
            }
            className={`${segmented_btn_base} ${color_mode === 'population' ? active_btn_class : inactive_btn_class}`}
          >
            {t.mapmodes.stadester.population || 'Population'}
          </button>
          <button
            type="button"
            data-flat-control={is_region_mode ? undefined : 'true'}
            onClick={() =>
              on_change_config((arg0_prev) => ({
                ...arg0_prev,
                colorMode: 'region',
              }))
            }
            className={`${segmented_btn_base} ${is_region_mode ? active_btn_class : inactive_btn_class}`}
          >
            {t.mapmodes.stadester.region || 'Region'}
          </button>
        </div>
      </div>

      {/* Colourscheme Selector (Growth Rate, Population, and Region) */}
      <D3ColorPaletteSelector
        compact
        defaultOption={is_region_mode ? {
          gradient: REGION_DEFAULT_GRADIENT,
          id: 'Default',
          name: t.mapmodes.stadester.defaultRegionPalette || 'Categorical (Default)',
          onSelect: () =>
            on_change_config((arg0_prev) => ({ ...arg0_prev, regionPalette: 'Default' })),
        } : undefined}
        label={t.sidebar.visualisation.colorPalette}
        value={active_palette}
        onChange={(arg0_pal) =>
          on_change_config((arg0_prev) => {
            if (is_region_mode)
              return { ...arg0_prev, regionPalette: arg0_pal }
            if (color_mode === 'population')
              return { ...arg0_prev, populationPalette: arg0_pal }
            return { ...arg0_prev, growthPalette: arg0_pal }
          })
        }
      />

      {/* Population Threshold (minPop) Slider & Number Input */}
      <div className="space-y-1.5">
        <div className="flex justify-between items-center gap-2 text-xs">
          <span className="text-muted-foreground min-w-0">{t.mapmodes.stadester.minPopThreshold || t.mapmodes.stadester.minPop || 'Min Population Threshold'}</span>
          <NumberInput
            compact
            min={0}
            max={10000000}
            step={1000}
            precision={0}
            value={min_pop <= 0.01 ? 0 : min_pop}
            onChange={(arg0_val) => {
              let parsed = parseFloat(arg0_val)
              let v = Number.isFinite(parsed) ? Math.max(0, parsed) : 0
              on_change_config((arg0_prev) => ({ ...arg0_prev, minPop: v }))
            }}
            containerClassName="w-20 h-6 shrink-0"
            className="text-right tabular-nums"
          />
        </div>
        <Slider
          value={[Math.min(1000000, Math.max(0, min_pop <= 0.01 ? 0 : min_pop))]}
          min={0}
          max={500000}
          step={5000}
          onValueChange={(arg0_vals: number[]) => {
            let next_val = arg0_vals[0] <= 0 ? 0 : arg0_vals[0]
            on_change_config((arg0_prev) => ({ ...arg0_prev, minPop: next_val }))
          }}
          className="cursor-pointer"
        />
        {/* Preset chips for Min Pop */}
        <div className="flex items-center gap-1 flex-wrap pt-0.5">
          {MIN_POP_PRESETS.map((arg0_preset) => {
            let is_sel = (arg0_preset.value === 0 && min_pop <= 0.01) || min_pop === arg0_preset.value
            return (
              <button
                key={arg0_preset.value}
                type="button"
                data-flat-control={is_sel ? undefined : 'true'}
                onClick={() =>
                  on_change_config((arg0_prev) => ({ ...arg0_prev, minPop: arg0_preset.value }))
                }
                className={`${chip_btn_base} ${is_sel ? active_btn_class : inactive_btn_class}`}
              >
                {arg0_preset.label}
              </button>
            )
          })}
        </div>
      </div>

      {/* Max Cities Limit Slider & Number/Text Input */}
      <div className="space-y-1.5">
        <div className="flex justify-between items-center gap-2 text-xs">
          <span className="text-muted-foreground min-w-0">{t.mapmodes.stadester.maxSettlements || t.mapmodes.stadester.maxCities || 'Max Settlements Displayed'}</span>
          {is_all_max ? (
            <input
              type="text"
              data-flat-control="true"
              value="All"
              onChange={(arg0_e) => {
                let digits = arg0_e.target.value.replace(/[^\d]/g, '')
                if (!digits)
                  return
                let v = Math.max(10, parseInt(digits, 10) || 100)
                on_change_config((arg0_prev) => ({ ...arg0_prev, maxCities: v }))
              }}
              className="w-20 h-6 px-1.5 bg-background border border-input rounded-none text-right text-xs leading-none tabular-nums text-foreground focus:outline-none focus:ring-1 focus:ring-ring shrink-0"
            />
          ) : (
            <NumberInput
              compact
              min={100}
              max={1000000}
              step={100}
              precision={0}
              value={max_cities}
              onChange={(arg0_val) => {
                let parsed = parseInt(arg0_val, 10)
                let v = Number.isNaN(parsed) ? 100 : Math.max(10, parsed)
                on_change_config((arg0_prev) => ({ ...arg0_prev, maxCities: v }))
              }}
              containerClassName="w-20 h-6 shrink-0"
              className="text-right tabular-nums"
            />
          )}
        </div>
        <Slider
          value={[is_all_max ? 10000 : Math.min(10000, max_cities)]}
          min={100}
          max={10000}
          step={100}
          onValueChange={(arg0_vals: number[]) => {
            on_change_config((arg0_prev) => ({ ...arg0_prev, maxCities: arg0_vals[0] }))
          }}
          className="cursor-pointer"
        />
        {/* Preset chips for Max Cities */}
        <div className="flex items-center gap-1 flex-wrap pt-0.5">
          {MAX_CITIES_PRESETS.map((arg0_preset) => {
            let is_sel = (arg0_preset.value === 0) ? is_all_max : (max_cities === arg0_preset.value)
            return (
              <button
                key={arg0_preset.value}
                type="button"
                data-flat-control={is_sel ? undefined : 'true'}
                onClick={() =>
                  on_change_config((arg0_prev) => ({ ...arg0_prev, maxCities: arg0_preset.value }))
                }
                className={`${chip_btn_base} ${is_sel ? active_btn_class : inactive_btn_class}`}
              >
                {arg0_preset.label}
              </button>
            )
          })}
        </div>
      </div>

      {/* Bubble Size Multiplier */}
      <div className="space-y-1.5">
        <div className="flex justify-between items-center gap-2 text-xs">
          <span className="text-muted-foreground">{t.mapmodes.stadester.bubbleSize || 'Circle Bubble Size'}</span>
          <span className="text-foreground tabular-nums font-bold shrink-0">{bubble_size.toFixed(2)}x</span>
        </div>
        <Slider
          value={[bubble_size]}
          min={0.4}
          max={2.5}
          step={0.05}
          onValueChange={(arg0_vals: number[]) => {
            on_change_config((arg0_prev) => ({ ...arg0_prev, bubbleSize: arg0_vals[0] }))
          }}
          className="cursor-pointer"
        />
      </div>

      {/* Large-City Contrast Slider */}
      <div className="space-y-1.5">
        <div className="flex justify-between items-center gap-2 text-xs">
          <span className="text-muted-foreground">{t.mapmodes.stadester.largeCityContrast || t.mapmodes.stadester.capitalContrast || 'Large-City Contrast'}</span>
          <span className="text-foreground tabular-nums font-bold shrink-0">{large_city_contrast.toFixed(2)}x</span>
        </div>
        <Slider
          value={[large_city_contrast]}
          min={0.2}
          max={2.5}
          step={0.05}
          onValueChange={(arg0_vals: number[]) => {
            on_change_config((arg0_prev) => ({ ...arg0_prev, largeCityContrast: arg0_vals[0] }))
          }}
          className="cursor-pointer"
        />
      </div>

      {/* Labels & Collision Filter Toggle */}
      <div className="space-y-1.5 pt-2 border-t border-border/40">
        <div className="flex items-center justify-between gap-3">
          <span className="text-foreground text-xs font-medium min-w-0">{t.mapmodes.stadester.cityLabels}</span>
          <div className="flex items-center gap-1 shrink-0">
            <button
              id="dataview-city-labels-settings-btn"
              type="button"
              data-flat-control={show_label_settings ? undefined : 'true'}
              onClick={() => set_show_label_settings((arg0_prev) => !arg0_prev)}
              className={`h-[22px] w-[22px] inline-flex items-center justify-center rounded-none border shrink-0 transition-colors cursor-pointer ${show_label_settings ? active_btn_class : inactive_btn_class}`}
              title={t.mapmodes.stadester.cityLabelSettings || 'City Label Settings'}
              aria-label={t.mapmodes.stadester.cityLabelSettings || 'City Label Settings'}
              aria-expanded={show_label_settings}
            >
              <Icon name="settings" size="0.8rem" />
            </button>
            <OnOffToggle
              checked={show_labels}
              compact
              onToggle={(arg0_next) =>
                on_change_config((arg0_prev) => ({
                  ...arg0_prev,
                  showLabels: arg0_next,
                }))
              }
            />
          </div>
        </div>

        {show_label_settings && (
          <div
            id="dataview-city-labels-settings-panel"
            className="space-y-2 pl-2.5 pt-1.5 pb-1 border-l-2 border-border/60"
          >
            {/* Label Style: Background vs 2px Halo */}
            <div className="space-y-1">
              <label className="text-muted-foreground block text-xs">{t.mapmodes.stadester.labelStyle || 'Label Style'}</label>
              <div className="grid grid-cols-2 gap-1">
                <button
                  type="button"
                  data-flat-control={!label_halo ? undefined : 'true'}
                  data-label-style="background"
                  onClick={() =>
                    on_change_config((arg0_prev) => ({
                      ...arg0_prev,
                      labelHalo: false,
                    }))
                  }
                  className={`${segmented_btn_base} ${!label_halo ? active_btn_class : inactive_btn_class}`}
                >
                  {t.mapmodes.stadester.labelBackground || 'Background'}
                </button>
                <button
                  type="button"
                  data-flat-control={label_halo ? undefined : 'true'}
                  data-label-style="halo"
                  onClick={() =>
                    on_change_config((arg0_prev) => ({
                      ...arg0_prev,
                      labelHalo: true,
                    }))
                  }
                  className={`${segmented_btn_base} ${label_halo ? active_btn_class : inactive_btn_class}`}
                >
                  {t.mapmodes.stadester.labelHalo || '2px Halo'}
                </button>
              </div>
            </div>

            {/* Label Alignment Preference: Left Align, Centre, Right Align */}
            <div className="space-y-1">
              <label className="text-muted-foreground block text-xs">{t.mapmodes.stadester.labelAlignment || 'Label Alignment'}</label>
              <div className="grid grid-cols-3 gap-1">
                <button
                  type="button"
                  data-flat-control={label_alignment === 'left' ? undefined : 'true'}
                  data-label-alignment="left"
                  onClick={() =>
                    on_change_config((arg0_prev) => ({
                      ...arg0_prev,
                      labelAlignment: 'left',
                    }))
                  }
                  className={`${segmented_btn_base} ${label_alignment === 'left' ? active_btn_class : inactive_btn_class}`}
                >
                  {t.mapmodes.stadester.labelAlignLeft || 'Left Align'}
                </button>
                <button
                  type="button"
                  data-flat-control={label_alignment === 'center' ? undefined : 'true'}
                  data-label-alignment="center"
                  onClick={() =>
                    on_change_config((arg0_prev) => ({
                      ...arg0_prev,
                      labelAlignment: 'center',
                    }))
                  }
                  className={`${segmented_btn_base} ${label_alignment === 'center' ? active_btn_class : inactive_btn_class}`}
                >
                  {t.mapmodes.stadester.labelAlignCentre || 'Centre'}
                </button>
                <button
                  type="button"
                  data-flat-control={label_alignment === 'right' ? undefined : 'true'}
                  data-label-alignment="right"
                  onClick={() =>
                    on_change_config((arg0_prev) => ({
                      ...arg0_prev,
                      labelAlignment: 'right',
                    }))
                  }
                  className={`${segmented_btn_base} ${label_alignment === 'right' ? active_btn_class : inactive_btn_class}`}
                >
                  {t.mapmodes.stadester.labelAlignRight || 'Right Align'}
                </button>
              </div>
            </div>

            {/* Force Middle Align Toggle */}
            <div className="flex items-center justify-between gap-3 pt-0.5">
              <span className="text-muted-foreground text-xs min-w-0">
                {t.mapmodes.stadester.labelForceMiddle || 'Force Middle Align'}
              </span>
              <OnOffToggle
                checked={label_force_middle}
                compact
                onToggle={(arg0_next) =>
                  on_change_config((arg0_prev) => ({
                    ...arg0_prev,
                    labelForceMiddle: arg0_next,
                  }))
                }
              />
            </div>

            {/* Label Background / Halo Colour */}
            <div className="space-y-1.5">
              <div className="flex justify-between items-center gap-2 text-xs">
                <span className="text-muted-foreground">
                  {label_halo
                    ? (t.mapmodes.stadester.labelHaloColour || 'Halo Colour')
                    : (t.mapmodes.stadester.labelBackgroundColour || 'Background Colour')}
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  <ColorPicker
                    label={label_halo
                      ? (t.mapmodes.stadester.labelHaloColour || 'Halo Colour')
                      : (t.mapmodes.stadester.labelBackgroundColour || 'Background Colour')}
                    title={t.mapmodes.borders.colourPicker || 'Custom colour picker'}
                    triggerVariant="swatch"
                    triggerClassName="w-4 h-4"
                    value={label_bg_color}
                    onChange={(arg0_rgba) => {
                      on_change_config((arg0_prev) => ({
                        ...arg0_prev,
                        labelBackgroundColor: arg0_rgba,
                      }))
                    }}
                  />
                  <span className="text-foreground tabular-nums uppercase font-bold shrink-0">
                    {formatHexColour(label_bg_color, '#000000')}
                  </span>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-1">
                {LABEL_BG_PRESETS.map((arg0_preset) => {
                  let is_active = areCssColoursEqual(label_bg_color, arg0_preset.hex)
                  let preset_label = (t.mapmodes.borders.colours as any)?.[arg0_preset.key] || arg0_preset.label
                  return (
                    <button
                      key={arg0_preset.key}
                      type="button"
                      data-flat-control={is_active ? undefined : 'true'}
                      data-label-bg-preset={arg0_preset.key}
                      onClick={() =>
                        on_change_config((arg0_prev) => ({
                          ...arg0_prev,
                          labelBackgroundColor: normaliseCssColourToRgba(arg0_preset.hex),
                        }))
                      }
                      className={`${segmented_btn_base} gap-1.5 ${is_active
                        ? 'border-primary bg-primary/20 text-foreground'
                        : inactive_btn_class
                      }`}
                    >
                      <span
                        className="w-2.5 h-2.5 inline-block border border-border shrink-0"
                        style={{ backgroundColor: arg0_preset.hex }}
                      />
                      <span>{preset_label}</span>
                    </button>
                  )
                })}
              </div>
            </div>

            {/* Label Opacity Slider */}
            <div className="space-y-1.5">
              <div className="flex justify-between items-center gap-2 text-xs">
                <span className="text-muted-foreground">{t.mapmodes.stadester.labelOpacity || 'Label Opacity'}</span>
                <span className="text-foreground tabular-nums font-bold shrink-0">{Math.round(label_opacity*100)}%</span>
              </div>
              <Slider
                aria-label={t.mapmodes.stadester.labelOpacity || 'Label Opacity'}
                value={[label_opacity]}
                min={0}
                max={1}
                step={0.05}
                onValueChange={(arg0_vals: number[]) => {
                  on_change_config((arg0_prev) => ({ ...arg0_prev, labelOpacity: arg0_vals[0] }))
                }}
                className="cursor-pointer"
              />
            </div>

            {/* Label Font Size Slider */}
            <div className="space-y-1.5">
              <div className="flex justify-between items-center gap-2 text-xs">
                <span className="text-muted-foreground">{t.mapmodes.stadester.labelFontSize || 'Font Size'}</span>
                <span className="text-foreground tabular-nums font-bold shrink-0">{label_font_size.toFixed(2).replace('.', ',')}×</span>
              </div>
              <Slider
                aria-label={t.mapmodes.stadester.labelFontSize || 'Font Size'}
                value={[label_font_size]}
                min={0.5}
                max={2.0}
                step={0.05}
                onValueChange={(arg0_vals: number[]) => {
                  on_change_config((arg0_prev) => ({ ...arg0_prev, labelFontSize: arg0_vals[0] }))
                }}
                className="cursor-pointer"
              />
            </div>

            {/* Country Sublabel Ratio Slider */}
            <div className="space-y-1.5">
              <div className="flex justify-between items-center gap-2 text-xs">
                <span className="text-muted-foreground">{t.mapmodes.stadester.labelCountryRatio || 'Country Label Ratio'}</span>
                <span className="text-foreground tabular-nums font-bold shrink-0">{label_country_ratio.toFixed(2).replace('.', ',')}×</span>
              </div>
              <Slider
                aria-label={t.mapmodes.stadester.labelCountryRatio || 'Country Label Ratio'}
                value={[label_country_ratio]}
                min={0.45}
                max={1.0}
                step={0.05}
                onValueChange={(arg0_vals: number[]) => {
                  on_change_config((arg0_prev) => ({ ...arg0_prev, labelCountryRatio: arg0_vals[0] }))
                }}
                className="cursor-pointer"
              />
            </div>
          </div>
        )}
      </div>

      {/* Zoom Heuristic Culling Aggressiveness Slider */}
      <div className="space-y-1.5 pt-2 border-t border-border/40">
        <div className="flex items-start justify-between gap-2 text-xs">
          <div className="flex flex-col gap-0.5 min-w-0 flex-1">
            <span className="text-foreground text-xs font-medium">{t.mapmodes.stadester.heuristicCulling}</span>
            {t.mapmodes.stadester.heuristicCullingDesc && (
              <span className="text-xs leading-snug text-muted-foreground">{t.mapmodes.stadester.heuristicCullingDesc}</span>
            )}
          </div>
          <span className="text-foreground tabular-nums font-bold shrink-0">
            {label_cull_strength <= 0
              ? (t.mapmodes.off || 'Off')
              : `${Math.round(label_cull_strength*100)}%`}
          </span>
        </div>
        <Slider
          aria-label={t.mapmodes.stadester.heuristicCulling}
          value={[label_cull_strength]}
          min={0}
          max={2.0}
          step={0.05}
          onValueChange={(arg0_vals: number[]) => {
            let next_strength = Math.round(arg0_vals[0]*100)/100
            on_change_config((arg0_prev) => ({
              ...arg0_prev,
              heuristicCulling: next_strength > 0,
              labelCullStrength: next_strength,
            }))
          }}
          className="cursor-pointer"
        />
      </div>

      {/* Capital Cities Display & Colour Settings */}
      <div className="space-y-1.5 pt-2 border-t border-border/40">
        <div className="flex items-center justify-between gap-3">
          <span className="text-foreground text-xs font-medium min-w-0">{t.mapmodes.stadester.capitalMarkers}</span>
          <OnOffToggle
            checked={is_show_capitals}
            compact
            onToggle={(arg0_next) =>
              on_change_config((arg0_prev) => ({
                ...arg0_prev,
                showCapitals: arg0_next,
              }))
            }
          />
        </div>

        {is_show_capitals && (
          <div className="space-y-1.5 pt-0.5">
            <div className="flex items-center justify-between gap-3">
              <span className="text-muted-foreground text-xs min-w-0">{t.mapmodes.stadester.capitalUnderlines}</span>
              <OnOffToggle
                checked={is_show_capital_underlines}
                compact
                onToggle={(arg0_next) =>
                  on_change_config((arg0_prev) => ({
                    ...arg0_prev,
                    showCapitalUnderlines: arg0_next,
                  }))
                }
              />
            </div>

            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                data-flat-control={!is_capital_constant ? undefined : 'true'}
                onClick={() =>
                  on_change_config((arg0_prev) => ({
                    ...arg0_prev,
                    capitalColorMode: 'state',
                  }))
                }
                className={`${segmented_btn_base} ${!is_capital_constant ? active_btn_class : inactive_btn_class}`}
              >
                {t.mapmodes.stadester.countryColour || 'Country Colour'}
              </button>
              <button
                type="button"
                data-flat-control={is_capital_constant ? undefined : 'true'}
                onClick={() =>
                  on_change_config((arg0_prev) => ({
                    ...arg0_prev,
                    capitalColorMode: 'constant',
                  }))
                }
                className={`${segmented_btn_base} ${is_capital_constant ? active_btn_class : inactive_btn_class}`}
              >
                {t.mapmodes.stadester.constantColour || 'Constant Colour'}
              </button>
            </div>

            {is_capital_constant && (
              <div className="space-y-1.5 pt-1">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="text-muted-foreground shrink-0">{t.mapmodes.stadester.customColour || 'Custom Colour'}</span>
                  <div className="flex items-center gap-1.5 min-w-0">
                    <ColorPicker
                      label={t.mapmodes.stadester.customColour || 'Custom Colour'}
                      triggerVariant="swatch"
                      triggerClassName="w-4 h-4"
                      value={config.capitalConstantColor || '#FFDC00'}
                      onChange={(arg0_rgba) =>
                        on_change_config((arg0_prev) => ({
                          ...arg0_prev,
                          capitalConstantColor: arg0_rgba,
                        }))
                      }
                    />
                    <input
                      type="text"
                      data-flat-control="true"
                      value={
                        config.capitalConstantColor
                          ? (parseCssColour(config.capitalConstantColor)
                            ? formatHexColour(config.capitalConstantColor)
                            : config.capitalConstantColor)
                          : '#FFDC00'
                      }
                      onChange={(arg0_e) =>
                        on_change_config((arg0_prev) => ({
                          ...arg0_prev,
                          capitalConstantColor: arg0_e.target.value,
                        }))
                      }
                      className="w-24 h-6 px-1.5 bg-background border border-input rounded-none text-right text-xs leading-none uppercase tabular-nums text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                    />
                  </div>
                </div>
                {/* Preset Chips */}
                <div className="flex items-center gap-1 pt-0.5 flex-wrap">
                  {[
                    { key: 'yellow', label: 'Yellow', value: '#FFDC00' },
                    { key: 'green', label: 'Green', value: '#5b8a5a' },
                    { key: 'red', label: 'Red', value: '#FF4136' },
                    { key: 'grey', label: 'Grey', value: '#969696' },
                    { key: 'cyan', label: 'Cyan', value: '#7FDBFF' },
                  ].map((arg0_preset) => {
                    let is_active = areCssColoursEqual(config.capitalConstantColor || '#FFDC00', arg0_preset.value)
                    let chip_label = (t.mapmodes.borders.colours as any)?.[arg0_preset.key] || arg0_preset.label
                    return (
                      <button
                        key={arg0_preset.value}
                        type="button"
                        data-flat-control={is_active ? undefined : 'true'}
                        onClick={() =>
                          on_change_config((arg0_prev) => ({
                            ...arg0_prev,
                            capitalConstantColor: normaliseCssColourToRgba(arg0_preset.value),
                          }))
                        }
                        className={`h-[22px] px-1.5 inline-flex items-center gap-1 text-xs leading-none font-medium rounded-none border transition-colors cursor-pointer ${is_active
                            ? 'border-primary text-foreground bg-muted'
                            : 'border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground'
                          }`}
                      >
                        <span className="w-2.5 h-2.5 inline-block border border-black/30 shrink-0" style={{ backgroundColor: arg0_preset.value }} />
                        {chip_label}
                      </button>
                    )
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
