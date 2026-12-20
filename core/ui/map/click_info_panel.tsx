import React, { useEffect, useLayoutEffect, useRef } from 'react'
import { CityPoint, InspectionData, StadesterConfig } from '@framework/geopng/types.ts'
import { ParsedDataLayer } from '@server/layer_parser.ts'
import { pickBestCityDisplayName } from '@framework/stadester/stadester_utils'
import type { HistoricalBorderFeature } from '@server/AtlasBordersService'
import type { HoveredRsnaInfo } from './use_rsna_layer'
import { formatRsnaNumber } from './use_rsna_layer'
import { formatLocalisedString, useLocalisation } from '@localisation'

export interface CursorPosStore {
  get: () => { x: number; y: number } | null
  set: (arg0_pos: { x: number; y: number } | null) => void
  subscribe: (arg0_listener: (arg0_pos: { x: number; y: number } | null) => void) => () => void
}

export interface ClickInfoPanelProps {
  activeLayer?: ParsedDataLayer | null
  activeVariableSelectors?: Record<string, string | string[]>
  cursorPosStore?: CursorPosStore
  hoveredCity?: CityPoint | null
  hoveredHistoricalFeature?: HistoricalBorderFeature | null
  hoveredRsnaInfo?: HoveredRsnaInfo | null
  info: InspectionData | null
  isMobile?: boolean
  pos: { x: number; y: number } | null
  stadesterConfig?: StadesterConfig
}

/**
 * Positions and scales the floating on-map tooltip element, clamping within parent bounds on mobile.
 *
 * @param {HTMLDivElement | null} arg0_el
 * @param {{ x: number; y: number } | null} arg1_pos
 * @param {{ is_mobile: boolean; offset_x: number; offset_y: number; scale_factor: number }} arg2_options
 *
 * @returns {void}
 */
function applyClickInfoPanelPosition (
  arg0_el: HTMLDivElement | null,
  arg1_pos: { x: number; y: number } | null,
  arg2_options: { is_mobile: boolean; offset_x: number; offset_y: number; scale_factor: number }
): void {
  //Convert from parameters
  let el = arg0_el
  let pos = arg1_pos
  let options = (arg2_options) ? arg2_options : { is_mobile: false, offset_x: 14, offset_y: -16, scale_factor: 1 }

  //Guard clauses
  if (!el)
    return
  if (!pos) {
    el.style.visibility = 'hidden'
    return
  }

  //Declare local instance variables
  let parent_el = el.offsetParent as HTMLElement | null
  let tx = pos.x + options.offset_x
  let ty = pos.y + options.offset_y

  //Function body
  if (options.is_mobile && parent_el) {
    let max_tx: number
    let max_ty: number
    let parent_h = parent_el.clientHeight
    let parent_w = parent_el.clientWidth
    let visual_h = el.offsetHeight*options.scale_factor
    let visual_w = el.offsetWidth*options.scale_factor

    if (tx + visual_w > parent_w - 6)
      tx = pos.x - visual_w - options.offset_x
    max_tx = Math.max(6, parent_w - visual_w - 6)
    max_ty = Math.max(6, parent_h - visual_h - 6)
    tx = Math.max(6, Math.min(max_tx, tx))
    ty = Math.max(6, Math.min(max_ty, ty))
  }

  el.style.visibility = 'visible'
  el.style.transform = options.is_mobile
    ? `translate3d(${tx}px, ${ty}px, 0) scale(${options.scale_factor})`
    : `translate3d(${tx}px, ${ty}px, 0)`
}

/**
 * Formats gender and age cohort selections into concise notation (e.g. T50-55, F15-45, 55-60; M80+).
 *
 * @param {string|string[]|undefined} arg0_gender
 * @param {string|string[]|undefined} arg1_age
 * @param {ParsedDataLayer|null} [arg2_active_layer]
 *
 * @returns {string}
 */
export function formatCohortDisplay(arg0_gender: string | string[] | undefined, arg1_age: string | string[] | undefined, arg2_active_layer?: ParsedDataLayer | null): string {
  //Convert from parameters
  let active_layer = arg2_active_layer
  let age_param = arg1_age
  let gender_param = arg0_gender

  //Declare local instance variables
  let age_keys: string[]
  let age_lookup: Record<string, { end: number; is_plus?: boolean; start: number }> = {
    '00': { start: 0, end: 1 },
    '01': { start: 1, end: 5 },
    '05': { start: 5, end: 10 },
    '10': { start: 10, end: 15 },
    '15': { start: 15, end: 20 },
    '20': { start: 20, end: 25 },
    '25': { start: 25, end: 30 },
    '30': { start: 30, end: 35 },
    '35': { start: 35, end: 40 },
    '40': { start: 40, end: 45 },
    '45': { start: 45, end: 50 },
    '50': { start: 50, end: 55 },
    '55': { start: 55, end: 60 },
    '60': { start: 60, end: 65 },
    '65': { start: 65, end: 70 },
    '70': { start: 70, end: 75 },
    '75': { start: 75, end: 80 },
    '80': { start: 80, end: 80, is_plus: true },
  }
  let age_ranges: string[] = []
  let current_range: { end: number; is_plus?: boolean; start: number } | null = null
  let fallback_labels: string[] = []
  let gender_list: string[] = []
  let has_f: boolean
  let has_m: boolean
  let merged_age_str: string
  let ordered_keys = ['00', '01', '05', '10', '15', '20', '25', '30', '35', '40', '45', '50', '55', '60', '65', '70', '75', '80']
  let sorted_keys: string[]

  //Normalise genders
  if (Array.isArray(gender_param)) {
    gender_list = gender_param
  } else if (gender_param) {
    gender_list = [gender_param]
  } else {
    gender_list = ['t']
  }

  //Normalise ages
  if (Array.isArray(age_param)) {
    age_keys = age_param
  } else if (age_param) {
    age_keys = [age_param]
  } else {
    age_keys = ordered_keys
  }

  //Sort ages by natural order
  sorted_keys = [...age_keys].sort((arg0_a, arg1_b) => {
    let idx_a = ordered_keys.indexOf(arg0_a)
    let idx_b = ordered_keys.indexOf(arg1_b)
    if (idx_a !== -1 && idx_b !== -1)
      return idx_a - idx_b
    return arg0_a.localeCompare(arg1_b)
  })

  //Compress age ranges
  for (let i = 0; i < sorted_keys.length; i++) {
    let local_key = sorted_keys[i]
    let local_info = age_lookup[local_key]

    if (local_info) {
      if (!current_range) {
        current_range = { start: local_info.start, end: local_info.end, is_plus: local_info.is_plus }
      } else if (current_range.end === local_info.start && !current_range.is_plus) {
        current_range.end = local_info.end
        if (local_info.is_plus)
          current_range.is_plus = true
      } else {
        if (current_range.is_plus) {
          age_ranges.push(`${current_range.start}+`)
        } else {
          age_ranges.push(`${current_range.start}-${current_range.end}`)
        }
        current_range = { start: local_info.start, end: local_info.end, is_plus: local_info.is_plus }
      }
    } else {
      let custom_name = active_layer?.variable_selectors?.age?.options?.[local_key]?.name || local_key
      fallback_labels.push(custom_name)
    }
  }

  if (current_range) {
    if (current_range.is_plus) {
      age_ranges.push(`${current_range.start}+`)
    } else {
      age_ranges.push(`${current_range.start}-${current_range.end}`)
    }
  }

  merged_age_str = [...age_ranges, ...fallback_labels].join(', ')
  if (sorted_keys.length === ordered_keys.length && age_ranges.length === 1 && age_ranges[0] === '0+')
    merged_age_str = ' All Ages'

  //Format gender prefixes
  has_f = gender_list.some((arg0_g) => arg0_g.toLowerCase() === 'f' || arg0_g.toLowerCase() === 'female')
  has_m = gender_list.some((arg0_g) => arg0_g.toLowerCase() === 'm' || arg0_g.toLowerCase() === 'male')

  //Return statement
  if (has_f && has_m) {
    return `F${merged_age_str}; M${merged_age_str}`
  } else if (has_f) {
    return `F${merged_age_str}`
  } else if (has_m) {
    return `M${merged_age_str}`
  } else {
    return `T${merged_age_str}`
  }
}

/**
 * Unified floating tooltip container displaying inspected pixel values and active overlays (e.g. Stadestér).
 *
 * @param {ClickInfoPanelProps} arg0_props
 * @returns {React.ReactElement|null}
 */
export let ClickInfoPanel: React.FC<ClickInfoPanelProps> = React.memo(function (arg0_props: ClickInfoPanelProps) {
  //Convert from parameters
  let props = (arg0_props) ? arg0_props : ({} as ClickInfoPanelProps)

  //Declare local instance variables
  let active_layer = props.activeLayer
  let active_selectors = props.activeVariableSelectors || {}
  let base_offset_y = -16
  let categorical_entry: { code?: string; id: number; name: string; rgb: [number, number, number] } | null = null
  let city_display_name = ''
  let cohort_label = ''
  let formatted_lat = ''
  let formatted_lng = ''
  let formatted_val = ''
  let has_historical = Boolean(props.hoveredHistoricalFeature)
  let has_raster = Boolean(props.info && (props.info.pixelX !== undefined || (props.info.value !== null && Number.isFinite(props.info.value))))
  let has_rsna = Boolean(props.hoveredRsnaInfo)
  let has_stadester = Boolean(props.stadesterConfig?.enabled && props.hoveredCity)
  let hovered_city = props.hoveredCity
  let hovered_historical = props.hoveredHistoricalFeature
  let hovered_rsna = props.hoveredRsnaInfo
  let info = props.info
  let is_age_sex = Boolean(
    active_layer?.type === 'raster.age_sex' ||
    active_layer?.id === 'age_sex'
  )
  let is_categorical = Boolean(
    active_layer?.legend?.type === 'categorical' ||
    active_layer?.legend?.type === 'land_surface_triphase'
  )
  let is_land_surface = Boolean(active_layer?.legend?.type === 'land_surface_triphase')
  let is_mobile = Boolean(props.isMobile)
  let is_percentage_unit = Boolean(
    active_layer?.unit && (
      active_layer.unit === '%' ||
      active_layer.unit.includes('%') ||
      active_layer.unit.toLowerCase().includes('percent')
    )
  )
  let is_profession = Boolean(
    active_layer?.type === 'raster.category_profession' ||
    active_layer?.id?.includes('profession')
  )
  let cursor_pos_store = props.cursorPosStore
  let localisation = useLocalisation()
  let offset_x: number
  let offset_y: number
  let panel_ref = useRef<HTMLDivElement>(null)
  let pos = cursor_pos_store ? (cursor_pos_store.get() || props.pos) : props.pos
  let profession_label = ''
  let scale_factor = is_mobile ? 0.75 : 1
  let stadester_config = props.stadesterConfig
  let t = localisation.t

  //Function body
  if (has_raster) {
    base_offset_y = -70
  } else if (has_rsna) {
    base_offset_y = -64
  } else if (has_stadester) {
    base_offset_y = -24
  }
  offset_x = Math.round(14*scale_factor)
  offset_y = Math.round(base_offset_y*scale_factor)

  useLayoutEffect(() => {
    applyClickInfoPanelPosition(
      panel_ref.current,
      cursor_pos_store ? (cursor_pos_store.get() || props.pos) : props.pos,
      { is_mobile, offset_x, offset_y, scale_factor }
    )
  }, [cursor_pos_store, hovered_city, hovered_historical, hovered_rsna, info, is_mobile, offset_x, offset_y, props.pos, scale_factor])

  useEffect(() => {
    if (!cursor_pos_store)
      return undefined

    return cursor_pos_store.subscribe((arg0_p) => {
      applyClickInfoPanelPosition(panel_ref.current, arg0_p, { is_mobile, offset_x, offset_y, scale_factor })
    })
  }, [cursor_pos_store, is_mobile, offset_x, offset_y, scale_factor])

  //Guard clauses
  if ((!has_raster && !has_stadester && !has_historical && !has_rsna) || (!cursor_pos_store && !pos))
    return null

  if (has_raster && info) {
    if (info.value !== null && Number.isFinite(info.value)) {
      if (is_categorical && active_layer?.legend?.categories) {
        let lookup_id = (is_land_surface)
          ? ((info.value > 0) ? 1 : ((info.value < 0) ? -1 : 0))
          : Math.round(info.value)
        categorical_entry = active_layer.legend.categories.find((arg0_c) => arg0_c.id === lookup_id) || null
        if (is_land_surface) {
          let phase_label = categorical_entry?.name || `Phase ${lookup_id}`
          formatted_val = `${phase_label} (${Math.abs(info.value).toFixed(2).replace('.', ',')})`
        } else if (categorical_entry) {
          formatted_val = categorical_entry.code
            ? `${categorical_entry.code} - ${categorical_entry.name}`
            : categorical_entry.name
        } else {
          formatted_val = `Class ${lookup_id}`
        }
      } else if (is_percentage_unit) {
        let pct_num = Math.abs(info.value) <= 1.0 ? info.value * 100 : info.value
        formatted_val = `${pct_num.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 2 }).replace('.', ',')}%`
      } else {
        formatted_val = info.value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      }
    } else {
      formatted_val = 'NA'
    }
    formatted_lat = info.lat.toLocaleString(undefined, { minimumFractionDigits: 5, maximumFractionDigits: 5 })
    formatted_lng = info.lng.toLocaleString(undefined, { minimumFractionDigits: 5, maximumFractionDigits: 5 })

    cohort_label = formatCohortDisplay(active_selectors.gender, active_selectors.age, active_layer)

    let raw_prof = active_selectors.profession
    if (Array.isArray(raw_prof)) {
      profession_label = raw_prof.map((arg0_p) => arg0_p.replace(/_/g, ' ')).join(', ')
    } else if (raw_prof) {
      profession_label = active_layer?.variable_selectors?.profession?.options?.[raw_prof]?.name || raw_prof.replace(/_/g, ' ')
    } else {
      profession_label = t.mapPanels.clickInfo.agriculture
    }
  }

  if (has_stadester && hovered_city) {
    city_display_name = hovered_city.shortName || pickBestCityDisplayName(
      hovered_city.name,
      hovered_city.other_names,
      stadester_config?.display_options
    )
  }

  //Return statement
  return (
    <div
      ref={panel_ref}
      className="absolute top-0 left-0 pointer-events-none z-10 rounded-none border border-border bg-popover/95 p-[var(--padding)] shadow-md font-sans text-[var(--body-font-size)] text-popover-foreground will-change-transform whitespace-nowrap"
      style={{
        minWidth: '200px',
        transform: pos
          ? (is_mobile ? `translate3d(${pos.x + offset_x}px, ${pos.y + offset_y}px, 0) scale(${scale_factor})` : `translate3d(${pos.x + offset_x}px, ${pos.y + offset_y}px, 0)`)
          : 'translate3d(-9999px, -9999px, 0)',
        transformOrigin: 'top left',
        transition: 'none',
        visibility: pos ? 'visible' : 'hidden',
        width: 'max-content',
      }}
    >
      {/* 1. Raster Inspection Section */}
      {has_raster && info && (
        <>
          <div className="font-bold text-foreground mb-1 flex items-baseline gap-1.5 whitespace-nowrap leading-snug">
            <span>X: {info.pixelX.toLocaleString()},</span>
            <span>Y: {info.pixelY.toLocaleString()}</span>
          </div>
          <div className="space-y-0.1 text-[var(--body-font-size)] font-light">
            <div className="flex items-baseline gap-1.5 whitespace-nowrap leading-snug">
              <span className="text-muted-foreground font-bold shrink-0">{t.mapPanels.clickInfo.value}</span>
              {categorical_entry && (
                <span
                  className="inline-block w-2.5 h-2.5 shrink-0 border border-white/30 self-center"
                  style={{ backgroundColor: `rgb(${categorical_entry.rgb[0]}, ${categorical_entry.rgb[1]}, ${categorical_entry.rgb[2]})` }}
                />
              )}
              <span className="font-bold text-foreground">{formatted_val}</span>
              {active_layer?.unit && !is_percentage_unit && !is_categorical && (
                <span className="text-[10px] text-muted-foreground font-mono ml-0.5">({active_layer.unit})</span>
              )}
            </div>
            <div className="flex items-baseline gap-1.5 whitespace-nowrap leading-snug">
              <span className="text-muted-foreground font-bold shrink-0">{t.mapPanels.clickInfo.latLng}</span>
              <span className="text-muted-foreground">
                {formatted_lat}, {formatted_lng}
              </span>
            </div>
            {info.countryName && (
              <div className="flex items-baseline gap-1.5 whitespace-nowrap leading-snug">
                <span className="text-muted-foreground font-bold shrink-0">{t.mapPanels.clickInfo.country}</span>
                <span className="font-bold text-primary">{info.countryName}</span>
              </div>
            )}

            {is_age_sex && (
              <div className="flex items-baseline gap-1.5 whitespace-nowrap leading-snug pt-1 border-t border-border/40">
                <span className="text-muted-foreground font-bold shrink-0">{t.mapPanels.clickInfo.cohort}</span>
                <span className={`font-bold ${cohort_label.startsWith('M')
                    ? 'text-blue-400'
                    : cohort_label.startsWith('F')
                      ? 'text-rose-400'
                      : 'text-primary'
                  }`}>
                  {cohort_label}
                </span>
              </div>
            )}

            {is_profession && (
              <div className="flex items-baseline gap-1.5 whitespace-nowrap leading-snug pt-1 border-t border-border/40">
                <span className="text-muted-foreground font-bold shrink-0">{t.mapPanels.clickInfo.sector}</span>
                <span className="font-bold text-primary">
                  {profession_label}
                </span>
              </div>
            )}
          </div>
        </>
      )}

      {/* 2. Appended Stadestér City Section */}
      {has_stadester && hovered_city && hovered_city.population >= 0.01 && (
        <div className={has_raster ? 'pt-1.5 mt-1.5 border-t border-border/60' : ''}>
          <div className="font-semibold text-foreground flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-primary shrink-0" />
            <span className="truncate">{city_display_name}</span>
            {hovered_city.country && (
              <span className="text-[10px] text-muted-foreground font-normal">({hovered_city.country})</span>
            )}
          </div>
          <div className="flex items-center gap-3 text-[11px] text-muted-foreground font-mono mt-0.5">
            <span>{t.mapPanels.clickInfo.pop} <strong className="text-foreground">{Math.round(hovered_city.population).toLocaleString('de-DE')}</strong></span>
            {hovered_city.growthRate !== undefined && (
              <span className="text-foreground">
                {(hovered_city.growthRate >= 0) ? '+' : ''}{(hovered_city.growthRate * 100).toFixed(2)}{t.mapPanels.clickInfo.perYear}
              </span>
            )}
          </div>
        </div>
      )}

      {/* 3. Appended Historical Country Section */}
      {has_historical && hovered_historical && (
        <div className={(has_raster || (has_stadester && hovered_city)) ? 'pt-1.5 mt-1.5 border-t border-border/60' : ''}>
          <div className="font-semibold text-foreground flex items-center gap-1.5">
            <span className="w-2 h-2 bg-red-500 shrink-0" />
            <span className="truncate">{hovered_historical.properties?.name || t.mapPanels.clickInfo.historicalEntity}</span>
          </div>
          <div className="flex items-center gap-2 text-[10px] text-muted-foreground font-mono mt-0.5">
            <span>
              {hovered_historical.properties?.startYear !== undefined && hovered_historical.properties?.endYear !== undefined
                ? `${hovered_historical.properties.startYear} - ${hovered_historical.properties.endYear}`
                : hovered_historical.properties?.date || ''}
            </span>
            {hovered_historical.properties?.keyframes && (
              <span className="text-muted-foreground">({hovered_historical.properties.keyframes.length} kf)</span>
            )}
          </div>
        </div>
      )}

      {/* 4. rSNA National Jurisdiction Tooltip Section */}
      {has_rsna && hovered_rsna && (
        <div className={(has_raster || has_historical || (has_stadester && hovered_city)) ? 'pt-1.5 mt-1.5 border-t border-border/60' : ''}>
          <div className="font-semibold text-foreground flex items-center gap-1.5">
            <span className="w-2 h-2 bg-[rgb(200,40,40)] shrink-0" />
            <span className="truncate">{hovered_rsna.name}</span>
            {hovered_rsna.iso2 && (
              <span className="px-1 py-0.2 text-[9px] font-mono bg-muted border border-border text-muted-foreground">
                {hovered_rsna.iso2}
              </span>
            )}
          </div>
          {hovered_rsna.maskSourceLabel && (
            <div className="text-[10px] text-muted-foreground/90 font-mono truncate">
              {hovered_rsna.maskSourceLabel}
            </div>
          )}
          <div className="text-[11px] text-muted-foreground truncate mt-0.5 max-w-[260px]">
            {hovered_rsna.indicatorName}
          </div>
          <div className="flex items-baseline gap-2 text-[11px] font-mono mt-0.5">
            {hovered_rsna.value !== null ? (
              <>
                <span className="font-bold text-primary">{formatRsnaNumber(hovered_rsna.value)}</span>
                {hovered_rsna.unit && (
                  <span className="text-[10px] text-muted-foreground">{hovered_rsna.unit}</span>
                )}
                {hovered_rsna.yearMatched && (
                  <span className="text-[10px] text-muted-foreground/80">
                    ({hovered_rsna.isInterpolated && hovered_rsna.interpFrom !== undefined && hovered_rsna.interpTo !== undefined
                      ? formatLocalisedString(t.rsna?.interpolatedRange || '£1£-£2£ interp.', hovered_rsna.interpFrom, hovered_rsna.interpTo)
                      : hovered_rsna.isCarriedForward
                        ? formatLocalisedString(t.rsna?.carriedFromYear || 'from £1£', hovered_rsna.yearMatched)
                        : hovered_rsna.yearMatched}
                    {hovered_rsna.source
                      ? ` · ${hovered_rsna.source === 'harmonised'
                        ? (t.rsna?.harmonised || 'Harmonised')
                        : hovered_rsna.source === 'br_mitchell'
                          ? 'BR Mitchell'
                          : hovered_rsna.source === 'wid'
                            ? 'WID'
                            : hovered_rsna.source === 'global_collaboratory'
                              ? 'Global Collaboratory'
                              : hovered_rsna.source}`
                      : ''})
                  </span>
                )}
                {hovered_rsna.effectiveEnvelope && (
                  <div className="text-[10px] text-muted-foreground/80 font-mono">
                    {t.rsna?.envelopeLabel || 'Envelope'}: {hovered_rsna.effectiveEnvelope[0]}-{hovered_rsna.effectiveEnvelope[1]}
                  </div>
                )}
              </>
            ) : (
              <span className="text-[10px] text-muted-foreground">
                {t.rsna?.clickToExplore || 'Click jurisdiction to explore tables'}
              </span>
            )}
          </div>
          {hovered_rsna.isFallback && hovered_rsna.fallbackRegionName && (
            <div className="text-[10px] text-amber-300/90 truncate mt-0.5 max-w-[260px]">
              {hovered_rsna.fallbackMethod === 'pop_share'
                ? formatLocalisedString(t.rsna?.regionalFallbackPopWeighted || 'Regional fallback: £1£ (pop. share)', hovered_rsna.fallbackRegionName)
                : formatLocalisedString(t.rsna?.regionalFallback || 'Regional fallback: £1£', hovered_rsna.fallbackRegionName)}
            </div>
          )}
        </div>
      )}
    </div>
  )
})

export default ClickInfoPanel
