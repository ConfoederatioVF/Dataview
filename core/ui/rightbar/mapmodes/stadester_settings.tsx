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
import { Icon } from '@ui/components/icon'
import { Slider } from '@ui/components/slider'
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '@ui/components/select'
import { formatLocalisedString, useLocalisation } from '@localisation'
import { D3ColorPaletteSelector } from '@ui/leftbar/d3_color_palette_selector'

export interface StadesterSettingsProps {
  cityCount?: number
  config: StadesterConfig
  layer?: ParsedDataLayer
  onChangeConfig: React.Dispatch<React.SetStateAction<StadesterConfig>>
}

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
  let city_count = props.cityCount
  let config = props.config
  let layer = props.layer
  let on_change_config = props.onChangeConfig

  //Declare local instance variables
  let available_versions = getAvailableStadesterVersions(layer || STADESTER_CONFIG?.stadester)
  let bubble_size = config.bubbleSize
  let color_mode = config.colorMode
  let dataset = resolveDefaultStadesterDataset(layer || STADESTER_CONFIG?.stadester, config.dataset)
  let heuristic_culling = (config.heuristicCulling !== undefined) ? Boolean(config.heuristicCulling) : true
  let label_font_size = (config.labelFontSize !== undefined && Number.isFinite(config.labelFontSize)) ? config.labelFontSize : 1.0
  let label_opacity = (config.labelOpacity !== undefined && Number.isFinite(config.labelOpacity)) ? config.labelOpacity : 1.0
  let large_city_contrast = (config.largeCityContrast !== undefined) ? config.largeCityContrast : 1.0
  let max_cities = config.maxCities
  let min_pop = config.minPop
  let [show_label_settings, set_show_label_settings] = useState<boolean>(false)
  let show_labels = config.showLabels
  let { locale, t } = useLocalisation()

  let is_all_max = max_cities <= 0
  let is_region_mode = color_mode === 'region' || color_mode === 'continent'
  let active_palette = is_region_mode
    ? (config.regionPalette || 'Default')
    : (color_mode === 'population' ? (config.populationPalette || 'Plasma') : (config.growthPalette || 'Rainbow'))

  //Function body
  //Return statement
  return (
    <div className="space-y-2.5 pt-1 text-xs">
      {/* City count & status header */}
      <div className="flex items-center justify-between pb-1 border-b border-border/40">
        <div className="flex items-center gap-1.5">
          <Icon name="location_city" className="text-primary text-xs" />
          <span className="font-semibold text-foreground">{t.mapmodes.stadester.title}</span>
        </div>
        {city_count !== undefined && (
          <span className="text-[10px] px-1.5 py-0.2 bg-primary/20 text-primary border border-primary/40 font-mono">
            {formatLocalisedString(t.mapmodes.stadester.renderedCount, city_count.toLocaleString('de-DE'))}
          </span>
        )}
      </div>

      {/* Dataset Version Selector */}
      <div className="space-y-1">
        <label className="text-muted-foreground block text-[11px]">{t.mapmodes.stadester.datasetVersion}</label>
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
        <label className="text-muted-foreground block text-[11px]">{t.mapmodes.stadester.circleStyle}</label>
        <div className="grid grid-cols-2 gap-1">
          <button
            type="button"
            onClick={() =>
              on_change_config((arg0_prev) => ({
                ...arg0_prev,
                filled: true,
                halo: false,
              }))
            }
            className={`px-1.5 py-1 text-[11px] rounded-none border text-center transition-colors cursor-pointer ${config.filled !== false && !config.halo
                ? 'bg-primary/20 text-primary border-primary font-bold shadow-xs'
                : 'bg-background hover:bg-muted text-muted-foreground border-border'
              }`}
          >
            {t.mapmodes.stadester.fill}
          </button>
          <button
            type="button"
            onClick={() =>
              on_change_config((arg0_prev) => ({
                ...arg0_prev,
                filled: false,
                halo: true,
              }))
            }
            className={`px-1.5 py-1 text-[11px] rounded-none border text-center transition-colors cursor-pointer ${config.halo || config.filled === false
                ? 'bg-primary/20 text-primary border-primary font-bold shadow-xs'
                : 'bg-background hover:bg-muted text-muted-foreground border-border'
              }`}
          >
            {t.mapmodes.stadester.outline}
          </button>
        </div>
      </div>

      {/* Circle Transparency / Opacity Slider */}
      <div className="space-y-1.5">
        <div className="flex justify-between items-center text-[11px]">
          <span className="text-muted-foreground">{t.mapmodes.stadester.circleOpacity || 'Circle Opacity'}</span>
          <span className="font-mono text-[10px] text-foreground">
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
          className="py-1 cursor-pointer"
        />
      </div>

      {/* Colour Mode Selector */}
      <div className="space-y-1">
        <label className="text-muted-foreground block text-[11px]">{t.mapmodes.stadester.colorMode}</label>
        <div className="grid grid-cols-3 gap-1">
          <button
            type="button"
            onClick={() =>
              on_change_config((arg0_prev) => ({
                ...arg0_prev,
                colorMode: 'growth',
              }))
            }
            className={`px-1.5 py-1 text-[11px] rounded-none border text-center transition-colors cursor-pointer ${color_mode === 'growth'
                ? 'bg-primary/20 text-primary border-primary font-bold shadow-xs'
                : 'bg-background hover:bg-muted text-muted-foreground border-border'
              }`}
          >
            {t.mapmodes.stadester.growthRate || 'Growth Rate'}
          </button>
          <button
            type="button"
            onClick={() =>
              on_change_config((arg0_prev) => ({
                ...arg0_prev,
                colorMode: 'population',
              }))
            }
            className={`px-1.5 py-1 text-[11px] rounded-none border text-center transition-colors cursor-pointer ${color_mode === 'population'
                ? 'bg-primary/20 text-primary border-primary font-bold shadow-xs'
                : 'bg-background hover:bg-muted text-muted-foreground border-border'
              }`}
          >
            {t.mapmodes.stadester.population || 'Population'}
          </button>
          <button
            type="button"
            onClick={() =>
              on_change_config((arg0_prev) => ({
                ...arg0_prev,
                colorMode: 'region',
              }))
            }
            className={`px-1.5 py-1 text-[11px] rounded-none border text-center transition-colors cursor-pointer ${color_mode === 'region' || color_mode === 'continent'
                ? 'bg-primary/20 text-primary border-primary font-bold shadow-xs'
                : 'bg-background hover:bg-muted text-muted-foreground border-border'
              }`}
          >
            {t.mapmodes.stadester.region || 'Region'}
          </button>
        </div>
      </div>

      {/* Colourscheme Selector (Growth Rate, Population, and Region) */}
      <D3ColorPaletteSelector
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
        <div className="flex justify-between items-center text-[11px]">
          <span className="text-muted-foreground">{t.mapmodes.stadester.minPopThreshold || t.mapmodes.stadester.minPop || 'Min Population Threshold'}</span>
          <div className="flex items-center gap-1 font-mono">
            <input
              type="number"
              min={0}
              max={10000000}
              step={1000}
              value={min_pop <= 0.01 ? 0 : min_pop}
              onChange={(arg0_e) => {
                let parsed = parseFloat(arg0_e.target.value)
                let v = Number.isFinite(parsed) ? Math.max(0, parsed) : 0
                on_change_config((arg0_prev) => ({ ...arg0_prev, minPop: v }))
              }}
              className="w-16 h-5 px-1 bg-background border border-input rounded-none text-right text-xs font-mono text-foreground"
            />
          </div>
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
        />
        {/* Preset chips for Min Pop */}
        <div className="flex items-center gap-1 flex-wrap pt-0.5">
          {MIN_POP_PRESETS.map((arg0_preset) => {
            let is_sel = (arg0_preset.value === 0 && min_pop <= 0.01) || min_pop === arg0_preset.value
            return (
              <button
                key={arg0_preset.value}
                type="button"
                onClick={() =>
                  on_change_config((arg0_prev) => ({ ...arg0_prev, minPop: arg0_preset.value }))
                }
                className={`px-1.5 py-0.5 text-[10px] rounded-none border transition-colors cursor-pointer ${is_sel
                    ? 'bg-primary text-primary-foreground border-primary font-bold shadow-xs'
                    : 'bg-background hover:bg-muted text-muted-foreground border-border'
                  }`}
              >
                {arg0_preset.label}
              </button>
            )
          })}
        </div>
      </div>

      {/* Max Cities Limit Slider & Number/Text Input */}
      <div className="space-y-1.5">
        <div className="flex justify-between items-center text-[11px]">
          <span className="text-muted-foreground">{t.mapmodes.stadester.maxSettlements || t.mapmodes.stadester.maxCities || 'Max Settlements Displayed'}</span>
          <div className="flex items-center gap-1 font-mono">
            {is_all_max ? (
              <input
                type="text"
                value="All"
                onChange={(arg0_e) => {
                  let digits = arg0_e.target.value.replace(/[^\d]/g, '')
                  if (!digits)
                    return
                  let v = Math.max(10, parseInt(digits, 10) || 100)
                  on_change_config((arg0_prev) => ({ ...arg0_prev, maxCities: v }))
                }}
                className="w-16 h-5 px-1 bg-background border border-input rounded-none text-right text-xs font-mono text-foreground"
              />
            ) : (
              <input
                type="number"
                min={100}
                step={100}
                value={max_cities}
                onChange={(arg0_e) => {
                  let parsed = parseInt(arg0_e.target.value, 10)
                  let v = Number.isNaN(parsed) ? 100 : Math.max(10, parsed)
                  on_change_config((arg0_prev) => ({ ...arg0_prev, maxCities: v }))
                }}
                className="w-16 h-5 px-1 bg-background border border-input rounded-none text-right text-xs font-mono text-foreground"
              />
            )}
          </div>
        </div>
        <Slider
          value={[is_all_max ? 10000 : Math.min(10000, max_cities)]}
          min={100}
          max={10000}
          step={100}
          onValueChange={(arg0_vals: number[]) => {
            on_change_config((arg0_prev) => ({ ...arg0_prev, maxCities: arg0_vals[0] }))
          }}
        />
        {/* Preset chips for Max Cities */}
        <div className="flex items-center gap-1 flex-wrap pt-0.5">
          {MAX_CITIES_PRESETS.map((arg0_preset) => {
            let is_sel = (arg0_preset.value === 0) ? is_all_max : (max_cities === arg0_preset.value)
            return (
              <button
                key={arg0_preset.value}
                type="button"
                onClick={() =>
                  on_change_config((arg0_prev) => ({ ...arg0_prev, maxCities: arg0_preset.value }))
                }
                className={`px-1.5 py-0.5 text-[10px] rounded-none border transition-colors cursor-pointer ${is_sel
                    ? 'bg-primary text-primary-foreground border-primary font-bold shadow-xs'
                    : 'bg-background hover:bg-muted text-muted-foreground border-border'
                  }`}
              >
                {arg0_preset.label}
              </button>
            )
          })}
        </div>
      </div>

      {/* Bubble Size Multiplier */}
      <div className="space-y-1.5">
        <div className="flex justify-between items-center text-[11px]">
          <span className="text-muted-foreground">{t.mapmodes.stadester.bubbleSize || 'Circle Bubble Size'}</span>
          <span className="text-foreground font-mono font-bold">{bubble_size.toFixed(2)}x</span>
        </div>
        <Slider
          value={[bubble_size]}
          min={0.4}
          max={2.5}
          step={0.05}
          onValueChange={(arg0_vals: number[]) => {
            on_change_config((arg0_prev) => ({ ...arg0_prev, bubbleSize: arg0_vals[0] }))
          }}
        />
      </div>

      {/* Large-City Contrast Slider */}
      <div className="space-y-1.5">
        <div className="flex justify-between items-center text-[11px]">
          <span className="text-muted-foreground">{t.mapmodes.stadester.largeCityContrast || t.mapmodes.stadester.capitalContrast || 'Large-City Contrast'}</span>
          <span className="text-foreground font-mono font-bold">{large_city_contrast.toFixed(2)}x</span>
        </div>
        <Slider
          value={[large_city_contrast]}
          min={0.2}
          max={2.5}
          step={0.05}
          onValueChange={(arg0_vals: number[]) => {
            on_change_config((arg0_prev) => ({ ...arg0_prev, largeCityContrast: arg0_vals[0] }))
          }}
        />
      </div>

      {/* Labels & Collision Filter Toggle */}
      <div className="space-y-1.5 pt-1 border-t border-border/40">
        <div className="flex items-center justify-between gap-2">
          <span className="text-foreground text-[11px] font-medium">{t.mapmodes.stadester.cityLabels}</span>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              id="dataview-city-labels-settings-btn"
              type="button"
              onClick={() => set_show_label_settings((arg0_prev) => !arg0_prev)}
              className={`h-5 w-5 inline-flex items-center justify-center rounded-none border transition-colors cursor-pointer ${show_label_settings
                ? 'bg-primary text-primary-foreground border-primary'
                : 'bg-background hover:bg-muted text-muted-foreground hover:text-foreground border-border/60'
                }`}
              title={t.mapmodes.stadester.cityLabelSettings || 'City Label Settings'}
              aria-label={t.mapmodes.stadester.cityLabelSettings || 'City Label Settings'}
              aria-expanded={show_label_settings}
            >
              <Icon name="settings" size="0.8rem" />
            </button>
            <button
              type="button"
              onClick={() =>
                on_change_config((arg0_prev) => ({
                  ...arg0_prev,
                  showLabels: !arg0_prev.showLabels,
                }))
              }
              className={`h-5 inline-flex items-center justify-center px-2 text-[10px] leading-none rounded-none border transition-colors cursor-pointer font-bold ${show_labels
                  ? 'bg-primary text-primary-foreground border-primary'
                  : 'bg-background hover:bg-muted text-muted-foreground border-border'
                }`}
            >
              {show_labels ? t.mapmodes.on : t.mapmodes.off}
            </button>
          </div>
        </div>

        {show_label_settings && (
          <div
            id="dataview-city-labels-settings-panel"
            className="space-y-2 pl-2 pt-1.5 pb-1 border-l-2 border-border/60"
          >
            {/* Label Opacity Slider */}
            <div className="space-y-1.5">
              <div className="flex justify-between items-center text-[11px]">
                <span className="text-muted-foreground">{t.mapmodes.stadester.labelOpacity || 'Label Opacity'}</span>
                <span className="text-foreground tabular-nums font-bold">{Math.round(label_opacity*100)}%</span>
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
              />
            </div>

            {/* Label Font Size Slider */}
            <div className="space-y-1.5">
              <div className="flex justify-between items-center text-[11px]">
                <span className="text-muted-foreground">{t.mapmodes.stadester.labelFontSize || 'Font Size'}</span>
                <span className="text-foreground tabular-nums font-bold">{label_font_size.toFixed(2).replace('.', ',')}×</span>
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
              />
            </div>
          </div>
        )}
      </div>

      {/* Zoom Heuristic Culling Toggle */}
      <div className="flex items-center justify-between pt-1 border-t border-border/40">
        <div className="flex flex-col">
          <span className="text-foreground text-[11px] font-medium">{t.mapmodes.stadester.heuristicCulling}</span>
          {t.mapmodes.stadester.heuristicCullingDesc && (
            <span className="text-[10px] text-muted-foreground">{t.mapmodes.stadester.heuristicCullingDesc}</span>
          )}
        </div>
        <button
          type="button"
          onClick={() =>
            on_change_config((arg0_prev) => ({
              ...arg0_prev,
              heuristicCulling: !(arg0_prev.heuristicCulling ?? true),
            }))
          }
          className={`px-2 py-0.5 text-[10px] rounded-none border transition-colors cursor-pointer font-bold ${heuristic_culling
              ? 'bg-primary text-primary-foreground border-primary'
              : 'bg-background hover:bg-muted text-muted-foreground border-border'
            }`}
        >
          {heuristic_culling ? t.mapmodes.on : t.mapmodes.off}
        </button>
      </div>

      {/* Capital Cities Display & Colour Settings */}
      <div className="space-y-1.5 pt-1.5 border-t border-border/30">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <span className="text-foreground text-[11px] font-medium">{t.mapmodes.stadester.capitalMarkers}</span>
          </div>
          <button
            type="button"
            onClick={() =>
              on_change_config((arg0_prev) => ({
                ...arg0_prev,
                showCapitals: arg0_prev.showCapitals === false ? true : false,
              }))
            }
            className={`px-2 py-0.5 text-[10px] rounded-none border transition-colors cursor-pointer font-bold ${config.showCapitals !== false
                ? 'bg-primary text-primary-foreground border-primary'
                : 'bg-background hover:bg-muted text-muted-foreground border-border'
              }`}
          >
            {config.showCapitals !== false ? t.mapmodes.on : t.mapmodes.off}
          </button>
        </div>

        {config.showCapitals !== false && (
          <div className="space-y-1.5 pt-0.5">
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground text-[11px]">{t.mapmodes.stadester.capitalUnderlines}</span>
              <button
                type="button"
                onClick={() =>
                  on_change_config((arg0_prev) => ({
                    ...arg0_prev,
                    showCapitalUnderlines: arg0_prev.showCapitalUnderlines === false ? true : false,
                  }))
                }
                className={`px-2 py-0.5 text-[10px] rounded-none border transition-colors cursor-pointer font-bold ${config.showCapitalUnderlines !== false
                    ? 'bg-primary text-primary-foreground border-primary'
                    : 'bg-background hover:bg-muted text-muted-foreground border-border'
                  }`}
              >
                {config.showCapitalUnderlines !== false ? t.mapmodes.on : t.mapmodes.off}
              </button>
            </div>

            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                onClick={() =>
                  on_change_config((arg0_prev) => ({
                    ...arg0_prev,
                    capitalColorMode: 'state',
                  }))
                }
                className={`px-1.5 py-1 text-[11px] rounded-none border text-center transition-colors cursor-pointer ${config.capitalColorMode !== 'constant'
                    ? 'bg-primary/20 text-primary border-primary font-bold shadow-xs'
                    : 'bg-background hover:bg-muted text-muted-foreground border-border'
                  }`}
              >
                {t.mapmodes.stadester.countryColour || 'Country Colour'}
              </button>
              <button
                type="button"
                onClick={() =>
                  on_change_config((arg0_prev) => ({
                    ...arg0_prev,
                    capitalColorMode: 'constant',
                  }))
                }
                className={`px-1.5 py-1 text-[11px] rounded-none border text-center transition-colors cursor-pointer ${config.capitalColorMode === 'constant'
                    ? 'bg-primary/20 text-primary border-primary font-bold shadow-xs'
                    : 'bg-background hover:bg-muted text-muted-foreground border-border'
                  }`}
              >
                {t.mapmodes.stadester.constantColour || 'Constant Colour'}
              </button>
            </div>

            {config.capitalColorMode === 'constant' && (
              <div className="space-y-1 pt-1">
                <div className="flex items-center justify-between text-[10px]">
                  <span className="text-muted-foreground">{t.mapmodes.stadester.customColour || 'Custom Colour'}</span>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="color"
                      value={config.capitalConstantColor || '#FFDC00'}
                      onChange={(arg0_e) =>
                        on_change_config((arg0_prev) => ({
                          ...arg0_prev,
                          capitalConstantColor: arg0_e.target.value,
                        }))
                      }
                      className="w-5 h-5 p-0 border border-border cursor-pointer bg-transparent"
                    />
                    <input
                      type="text"
                      value={config.capitalConstantColor || '#FFDC00'}
                      onChange={(arg0_e) =>
                        on_change_config((arg0_prev) => ({
                          ...arg0_prev,
                          capitalConstantColor: arg0_e.target.value,
                        }))
                      }
                      className="w-16 h-5 px-1 bg-background border border-input rounded-none text-right text-[10px] font-mono text-foreground"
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
                    let is_active = (config.capitalConstantColor || '#FFDC00').toLowerCase() === arg0_preset.value.toLowerCase()
                    let chip_label = (t.mapmodes.borders.colours as any)?.[arg0_preset.key] || arg0_preset.label
                    return (
                      <button
                        key={arg0_preset.value}
                        type="button"
                        onClick={() =>
                          on_change_config((arg0_prev) => ({
                            ...arg0_prev,
                            capitalConstantColor: arg0_preset.value,
                          }))
                        }
                        className={`px-1.5 py-0.5 text-[9px] rounded-none border transition-colors cursor-pointer flex items-center gap-1 ${is_active
                            ? 'border-primary font-bold text-foreground bg-muted'
                            : 'border-border text-muted-foreground hover:bg-muted'
                          }`}
                      >
                        <span className="w-2 h-2 inline-block border border-black/30" style={{ backgroundColor: arg0_preset.value }} />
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
