import React, { useEffect, useMemo, useState } from 'react'
import { DraggableInfoPopup } from '@ui/components/draggable_info_popup'
import { Icon } from '@ui/components/icon'
import { MapRsnaIndicatorOptions, RsnaConfig, RsnaDatasetMode, evaluateRsnaSeriesAtYear, extractRsnaPointRawValue, formatRsnaNumber, getRsnaActionButtonClass } from './use_rsna_layer'
import { RsnaIndicatorSparkline } from './rsna_indicator_sparkline'
import { formatLocalisedString, useLocalisation } from '@localisation'

/**
 * Resolves the active temporal domain `[minYear, maxYear]` for an indicator series,
 * intersecting with the territory's `effective_envelope` when they overlap so both
 * the indicator value and areal mask are active at the scrubbed date.
 *
 * @param {any[] | undefined} arg0_arr
 * @param {any} [arg1_envelope]
 *
 * @returns {[number, number] | null}
 */
function resolveSeriesActiveYearDomain (
  arg0_arr: any[] | undefined,
  arg1_envelope?: any
): [number, number] | null {
  //Convert from parameters
  let arr = arg0_arr
  let envelope = arg1_envelope

  //Guard clauses
  if (!Array.isArray(arr) || arr.length === 0)
    return null

  //Declare local instance variables
  let max_yr = -Infinity
  let min_yr = Infinity

  //Function body
  for (let i = 0; i < arr.length; i++) {
    let y = Number(arr[i]?.[0])
    if (Number.isFinite(y)) {
      if (y < min_yr) min_yr = y
      if (y > max_yr) max_yr = y
    }
  }
  if (!Number.isFinite(min_yr) || !Number.isFinite(max_yr))
    return null

  if (Array.isArray(envelope) && envelope.length > 0) {
    let segs: Array<[number, number]> = Array.isArray(envelope[0]) ? envelope : [envelope]
    let overlap_max = -Infinity
    let overlap_min = Infinity
    for (let i = 0; i < segs.length; i++) {
      let s0 = Number(segs[i]?.[0])
      let s1 = Number(segs[i]?.[1])
      if (!Number.isFinite(s0) || !Number.isFinite(s1))
        continue
      let lo = Math.max(min_yr, Math.min(s0, s1))
      let hi = Math.min(max_yr, Math.max(s0, s1))
      if (lo <= hi) {
        if (lo < overlap_min) overlap_min = lo
        if (hi > overlap_max) overlap_max = hi
      }
    }
    if (Number.isFinite(overlap_min) && Number.isFinite(overlap_max) && overlap_min <= overlap_max)
      return [overlap_min, overlap_max]
  }

  //Return statement
  return [min_yr, max_yr]
}

export interface RsnaTerritoryPanelProps {
  activeBucket: string
  activeIndicator: string
  activeSource?: RsnaDatasetMode
  anchorPos?: { x: number; y: number } | null
  cascadeIndex?: number
  currentYear: number
  embedded?: boolean
  focusPulse?: number
  initialBucket?: string | null
  initialIndicator?: string | null
  onClose: () => void
  onFocus?: () => void
  onMapIndicator?: (
    arg0_bucket: string,
    arg1_indicator: string,
    arg2_source?: RsnaConfig['source'],
    arg3_options?: MapRsnaIndicatorOptions
  ) => void
  onOpenGlobalExplorer?: (arg0_opts?: { bucket?: string; indicator?: string; tab?: 'catalog' | 'territories'; territoryId?: string }) => void
  onSelectTerritoryId?: (arg0_id: string, arg1_screen?: { x: number; y: number } | null, arg2_label?: string, arg3_source_label?: string) => void
  panelId?: string
  sidebarWidth?: number
  territoryId: string | null
  zIndex?: number
}

/**
 * Atlas-style anchored popup window allowing interactive search across econometric tables and
 * indicators for a clicked national jurisdiction or historical polity.
 *
 * @param {RsnaTerritoryPanelProps} arg0_props
 *
 * @returns {React.ReactElement | null}
 */
export let RsnaTerritoryPanel: React.FC<RsnaTerritoryPanelProps> = function (arg0_props) {
  //Convert from parameters
  let props = arg0_props
  let active_source = props.activeSource || 'harmonised'
  let anchor_pos = props.anchorPos
  let cascade_index = props.cascadeIndex ?? 0
  let current_year = props.currentYear
  let embedded = Boolean(props.embedded)
  let focus_pulse = props.focusPulse ?? 0
  let panel_id = props.panelId || `dataview-rsna-territory-panel-${props.territoryId || 'active'}`
  let sidebar_width = props.sidebarWidth
  let territory_id = props.territoryId

  //Hooks
  let [bundle, set_bundle] = useState<any | null>(null)
  let [expanded_ind_key, set_expanded_ind_key] = useState<string | null>(null)
  let [expanded_tables, set_expanded_tables] = useState<Record<string, boolean>>({})
  let [is_loading, set_is_loading] = useState<boolean>(false)
  let [search_query, set_search_query] = useState<string>('')
  let [selected_section, set_selected_section] = useState<string>('ALL')
  let [show_raw, set_show_raw] = useState<boolean>(
    active_source === 'br_mitchell' || active_source === 'wid' || active_source === 'global_collaboratory'
  )
  let { t } = useLocalisation()

  useEffect(() => {
    set_show_raw(active_source === 'br_mitchell' || active_source === 'wid' || active_source === 'global_collaboratory')
  }, [active_source])

  useEffect(() => {
    if (!territory_id) {
      set_bundle(null)
      return
    }
    let active = true
    set_is_loading(true)
    fetch(`/api/rsna/territory?id=${encodeURIComponent(territory_id)}`)
      .then((arg0_r) => (arg0_r.ok ? arg0_r.json() : null))
      .then((arg0_d) => {
        if (active) {
          set_bundle(arg0_d)
          set_is_loading(false)
          set_expanded_ind_key(null)
          set_selected_section('ALL')
          if (arg0_d?.buckets) {
            let keys = Object.keys(arg0_d.buckets).sort()
            let pref_bk = (props.initialBucket && arg0_d.buckets[props.initialBucket])
              ? props.initialBucket
              : (arg0_d.buckets[props.activeBucket] ? props.activeBucket : keys[0])
            set_expanded_tables(pref_bk ? { [pref_bk]: true } : {})
            if (pref_bk && props.initialIndicator && arg0_d.buckets[pref_bk]?.[props.initialIndicator])
              set_expanded_ind_key(`${pref_bk}::${props.initialIndicator}`)
          }
        }
      })
      .catch(() => {
        if (active) {
          set_bundle(null)
          set_is_loading(false)
        }
      })
    return () => { active = false }
  }, [territory_id])

  useEffect(() => {
    if (!bundle?.buckets || !props.initialBucket || !bundle.buckets[props.initialBucket])
      return
    set_expanded_tables((arg0_prev) => ({ ...arg0_prev, [props.initialBucket!]: true }))
    if (props.initialIndicator && bundle.buckets[props.initialBucket]?.[props.initialIndicator])
      set_expanded_ind_key(`${props.initialBucket}::${props.initialIndicator}`)
  }, [bundle, props.initialBucket, props.initialIndicator])

  let bucket_meta = bundle?.bucket_meta || {}
  let ind_meta = bundle?.indicator_meta || {}
  let meta = bundle?.meta || {}
  let buckets = bundle?.buckets || {}

  let section_list = useMemo(() => {
    let set = new Set<string>()
    let bks = Object.keys(buckets)
    for (let i = 0; i < bks.length; i++) {
      let s = bucket_meta[bks[i]]?.section_name
      if (s)
        set.add(s)
    }
    return Array.from(set).sort((arg0_a, arg1_b) => arg0_a.localeCompare(arg1_b))
  }, [buckets, bucket_meta])

  let filtered_tables = useMemo(() => {
    let bks = Object.keys(buckets)
    let q = search_query.trim().toLowerCase()
    let rows: Array<{
      bucketId: string
      bucketName: string
      indicators: Array<{ id: string; name: string; srcMap: any; unit: string }>
      sectionName: string
    }> = []

    for (let i = 0; i < bks.length; i++) {
      let bk = bks[i]
      let b_name = bucket_meta[bk]?.name || bk
      let s_name = bucket_meta[bk]?.section_name || 'National Accounts'
      if (selected_section !== 'ALL' && s_name !== selected_section)
        continue

      let bucket_matches = Boolean(q && (b_name.toLowerCase().includes(q) || s_name.toLowerCase().includes(q)))
      let ind_map = buckets[bk] || {}
      let ind_keys = Object.keys(ind_map)
      let matched_inds: Array<{ id: string; name: string; srcMap: any; unit: string }> = []

      for (let k = 0; k < ind_keys.length; k++) {
        let ik = ind_keys[k]
        let i_name = ind_meta[bk]?.[ik]?.name || ik
        let i_unit = ind_meta[bk]?.[ik]?.unit || ''
        if (!q || bucket_matches || i_name.toLowerCase().includes(q) || i_unit.toLowerCase().includes(q)) {
          matched_inds.push({
            id: ik,
            name: i_name,
            srcMap: ind_map[ik],
            unit: i_unit,
          })
        }
      }

      if (matched_inds.length > 0) {
        matched_inds.sort((arg0_a, arg1_b) => arg0_a.name.localeCompare(arg1_b.name))
        rows.push({
          bucketId: bk,
          bucketName: b_name,
          indicators: matched_inds,
          sectionName: s_name,
        })
      }
    }

    rows.sort((arg0_a, arg1_b) => arg0_a.bucketName.localeCompare(arg1_b.bucketName))
    return rows
  }, [buckets, bucket_meta, ind_meta, search_query, selected_section])

  //Guard clauses
  if (!territory_id)
    return null

  let related: any[] = bundle?.related_territories || []
  let aliases = meta.aliases || {}
  let source_badges: string[] = []
  if (meta.corpus === 'brm' || (aliases.brm?.length || 0) > 0) source_badges.push('BRM')
  if (meta.corpus === 'wid' || (aliases.wid?.length || 0) > 0) source_badges.push('WID')
  if (meta.corpus === 'gc' || (aliases.gc?.length || 0) > 0) source_badges.push('GC')

  let jurisdiction_label = meta.mask_source_label
    ? meta.mask_source_label
    : meta.is_historical
      ? (t.rsna?.historicalPolity || 'Historical Polity')
      : (t.rsna?.nationalJurisdiction || 'National Jurisdiction')
  let env_arr = Array.isArray(meta.effective_envelope) ? meta.effective_envelope : meta.data_year_domain
  let domain_str = Array.isArray(env_arr)
    ? `${env_arr[0]} - ${env_arr[1]}`
    : ''

  let handleExportCsv = function () {
    let lines = ['table_name,indicator_name,source,year,value,raw_value,unit']
    for (let i = 0; i < filtered_tables.length; i++) {
      let tbl = filtered_tables[i]
      for (let k = 0; k < tbl.indicators.length; k++) {
        let ind = tbl.indicators[k]
        let src_names = Object.keys(ind.srcMap)
        for (let s = 0; s < src_names.length; s++) {
          let sn = src_names[s]
          let pts = ind.srcMap[sn]
          for (let p = 0; p < pts.length; p++) {
            lines.push(`"${tbl.bucketName.replace(/"/g, '""')}","${ind.name.replace(/"/g, '""')}",${sn},${pts[p][0]},${pts[p][1]},${extractRsnaPointRawValue(pts[p])},"${ind.unit}"`)
          }
        }
      }
    }
    let blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' })
    let url = URL.createObjectURL(blob)
    let a = document.createElement('a')
    a.href = url
    a.download = `rsna_${territory_id}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  let header_el = !embedded ? (
    <div className="flex items-start justify-between border-b border-border/70 px-2.5 pt-2.5 pb-2 shrink-0 gap-2">
      <div className="flex items-center gap-2 min-w-0">
        <div className="w-8 h-8 rounded-none bg-muted/40 border border-border flex items-center justify-center shrink-0">
          <Icon name="texture" className="text-foreground text-base" />
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <h3 className="text-sm font-bold text-foreground truncate" title={meta.name || territory_id}>
              {meta.name || territory_id}
            </h3>
            {meta.iso2 && (
              <span className="px-1 py-0.2 text-[9px] font-mono font-bold bg-muted border border-border text-foreground shrink-0">
                {meta.iso2}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground font-mono truncate">
            <span className="text-foreground font-semibold">{jurisdiction_label}</span>
            {domain_str && (
              <>
                <span>·</span>
                <span>{domain_str}</span>
              </>
            )}
            {source_badges.length > 0 && (
              <>
                <span>·</span>
                <span>{source_badges.join('/')}</span>
              </>
            )}
          </div>
        </div>
      </div>

      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          onClick={handleExportCsv}
          title={t.rsna?.exportCsv || 'Export CSV'}
          className="p-1 border border-border/50 text-muted-foreground hover:text-foreground cursor-pointer transition-colors"
        >
          <Icon name="download" className="text-xs" />
        </button>
        <button
          type="button"
          onClick={props.onClose}
          className="p-1 text-muted-foreground hover:text-foreground cursor-pointer transition-colors"
        >
          <Icon name="close" className="text-sm" />
        </button>
      </div>
    </div>
  ) : null

  return (
    <DraggableInfoPopup
      id={panel_id}
      anchorPos={anchor_pos}
      cascadeIndex={cascade_index}
      className="animate-in fade-in-0 zoom-in-95 duration-150"
      defaultWidth={470}
      embedded={embedded}
      embeddedClassName="w-full text-foreground select-none font-sans flex flex-col space-y-1.5"
      focusPulse={focus_pulse}
      header={header_el}
      maxHeight={540}
      minHeight={300}
      minWidth={340}
      onFocus={props.onFocus}
      sidebarWidth={sidebar_width}
      zIndex={props.zIndex}
    >

      {embedded && (
        <div className="pb-1.5 border-b border-border/60 flex items-center justify-between gap-2 shrink-0">
          <div className="min-w-0 flex items-center gap-1.5 text-[11px] text-muted-foreground font-mono truncate">
            {meta.iso2 && (
              <span className="px-1 py-0.2 text-[9px] font-mono font-bold bg-muted border border-border text-foreground shrink-0">
                {meta.iso2}
              </span>
            )}
            <span className="text-foreground font-semibold truncate">{jurisdiction_label}</span>
            {domain_str && (
              <>
                <span>·</span>
                <span className="shrink-0">{domain_str}</span>
              </>
            )}
            {source_badges.length > 0 && (
              <>
                <span>·</span>
                <span className="shrink-0">{source_badges.join('/')}</span>
              </>
            )}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={handleExportCsv}
              title={t.rsna?.exportCsv || 'Export CSV'}
              className="p-1 border border-border/50 text-muted-foreground hover:text-foreground cursor-pointer transition-colors"
            >
              <Icon name="download" className="text-xs" />
            </button>
          </div>
        </div>
      )}

      {/* Tabular Navigation Strip (Global <-> National Accounts Explorer) */}
      {props.onOpenGlobalExplorer && (
        <div className="px-2.5 py-1 border-b border-border/50 bg-background/60 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-1 min-w-0">
            <button
              type="button"
              onClick={() => props.onOpenGlobalExplorer!({
                bucket: props.activeBucket,
                indicator: props.activeIndicator,
                tab: 'catalog',
                territoryId: territory_id,
              })}
              className={getRsnaActionButtonClass(false)}
            >
              <Icon name="menu_book" size={12} className="mr-1" />
              <span>{t.rsna?.globalExplorer || 'Global Explorer'}</span>
            </button>
            <Icon name="chevron_right" size={12} className="text-muted-foreground shrink-0" />
            <span className="px-1.5 h-[20px] inline-flex items-center text-[10px] border border-[rgb(200,40,40)] bg-[rgb(200,40,40)]/20 text-foreground font-bold truncate">
              {meta.name || territory_id}
            </span>
          </div>
          <button
            type="button"
            onClick={() => props.onOpenGlobalExplorer!({
              bucket: props.activeBucket,
              indicator: props.activeIndicator,
              tab: 'territories',
              territoryId: territory_id,
            })}
            className={getRsnaActionButtonClass(false)}
          >
            {t.rsna?.viewTables || 'View Tables'}
          </button>
        </div>
      )}

      {/* Related Polities Bar */}
      {related.length > 0 && props.onSelectTerritoryId && (
        <div className="px-2.5 py-1.5 border-b border-border/50 bg-muted/15 flex items-center gap-1.5 overflow-x-auto custom-scrollbar shrink-0">
          <span className="text-[10px] text-muted-foreground uppercase tracking-wider shrink-0">
            {t.rsna?.relatedPolities || 'Related Polities'}:
          </span>
          {related.map((arg0_rel) => {
            let short_rel_src = arg0_rel.mask_source_label ? arg0_rel.mask_source_label.replace(' Areal Mask', '') : undefined
            return (
              <button
                key={arg0_rel.id}
                type="button"
                onClick={(arg0_e) => props.onSelectTerritoryId!(arg0_rel.id, { x: arg0_e.clientX, y: arg0_e.clientY }, arg0_rel.name, short_rel_src)}
                className="px-1.5 py-0.5 text-[10px] border border-border/60 bg-background/60 hover:border-[rgb(200,40,40)] hover:text-foreground cursor-pointer shrink-0 transition-colors"
              >
                {arg0_rel.name}{short_rel_src ? ` · ${short_rel_src}` : ''}
              </button>
            )
          })}
        </div>
      )}

      {/* Search & Filter Toolbar */}
      <div className="p-2 border-b border-border/60 bg-background/40 space-y-1.5 shrink-0">
        <div className="relative flex items-center">
          <Icon name="search" className="text-xs text-muted-foreground absolute left-2 pointer-events-none" />
          <input
            type="text"
            value={search_query}
            onChange={(arg0_e) => {
              set_search_query(arg0_e.target.value)
            }}
            placeholder={t.rsna?.searchTablesPlaceholder || 'Search econometric tables & indicators...'}
            className="w-full h-7 pl-7 pr-7 bg-card border border-border text-foreground text-[11px] focus:outline-none focus:border-[rgb(200,40,40)]"
          />
          {search_query && (
            <button
              type="button"
              onClick={() => {
                set_search_query('')
              }}
              className="absolute right-2 text-muted-foreground hover:text-foreground cursor-pointer"
            >
              <Icon name="close" className="text-xs" />
            </button>
          )}
        </div>

        {section_list.length > 1 && (
          <div className="flex items-center gap-1 overflow-x-auto custom-scrollbar pb-0.5">
            <button
              type="button"
              onClick={() => {
                set_selected_section('ALL')
              }}
              className={`px-1.5 py-0.5 text-[10px] font-medium border cursor-pointer shrink-0 transition-colors ${selected_section === 'ALL'
                ? 'border-[rgb(200,40,40)] bg-[rgb(200,40,40)]/20 text-foreground'
                : 'border-border/50 text-muted-foreground hover:text-foreground'
                }`}
            >
              {t.rsna?.allTables || 'All Tables'}
            </button>
            {section_list.map((arg0_sec) => (
              <button
                key={arg0_sec}
                type="button"
                onClick={() => {
                  set_selected_section(arg0_sec)
                }}
                className={`px-1.5 py-0.5 text-[10px] font-medium border cursor-pointer shrink-0 transition-colors ${selected_section === arg0_sec
                  ? 'border-[rgb(200,40,40)] bg-[rgb(200,40,40)]/20 text-foreground'
                  : 'border-border/50 text-muted-foreground hover:text-foreground'
                  }`}
              >
                {arg0_sec}
              </button>
            ))}
          </div>
        )}

        <div className="flex items-center justify-between text-[10px]">
          <span className="text-muted-foreground">
            {filtered_tables.length} tables · Year <strong className="font-mono text-foreground">{Math.round(current_year)}</strong>
          </span>
          <button
            type="button"
            onClick={() => set_show_raw(!show_raw)}
            className="px-1.5 py-0.5 border border-border/60 hover:bg-muted/40 text-foreground cursor-pointer"
          >
            {show_raw ? (t.rsna?.rawSource || 'Raw Source') : (t.rsna?.harmonised || 'Harmonised')}
          </button>
        </div>
      </div>

      {/* Scrollable Collapsible Table Explorer */}
      <div className={embedded ? 'p-1 space-y-1.5' : 'flex-1 min-h-0 bg-card overflow-y-auto overflow-x-hidden custom-scrollbar p-2 space-y-1.5'}>
        {is_loading ? (
          <div className="py-8 flex items-center justify-center gap-2 text-muted-foreground text-xs">
            <Icon name="sync" className="animate-spin text-sm" />
            <span>Loading econometric ledger...</span>
          </div>
        ) : filtered_tables.length === 0 ? (
          <div className="py-8 text-center text-muted-foreground text-xs px-4">
            {t.rsna?.noTablesFound || 'No matching econometric tables or indicators.'}
          </div>
        ) : (
          filtered_tables.map((arg0_tbl) => {
            let is_open = Boolean(search_query.trim()) || Boolean(expanded_tables[arg0_tbl.bucketId])
            let is_mapped_tbl = arg0_tbl.bucketId === props.activeBucket
            return (
              <div key={arg0_tbl.bucketId} className="border border-border bg-card/50">
                <button
                  type="button"
                  onClick={() => {
                    set_expanded_tables((arg0_prev) => ({
                      ...arg0_prev,
                      [arg0_tbl.bucketId]: !arg0_prev[arg0_tbl.bucketId],
                    }))
                  }}
                  className={`w-full flex items-center justify-between gap-2 px-2 py-1 text-left cursor-pointer transition-colors ${is_mapped_tbl
                    ? 'bg-[rgb(200,40,40)]/20 hover:bg-[rgb(200,40,40)]/30'
                    : 'bg-muted/40 hover:bg-muted/70'
                    }`}
                >
                  <div className="min-w-0 leading-tight">
                    <div className="text-[11px] font-bold text-foreground truncate">{arg0_tbl.bucketName}</div>
                    <div className="text-[9px] text-muted-foreground truncate">
                      {arg0_tbl.sectionName} · {arg0_tbl.indicators.length} indicators
                    </div>
                  </div>
                  <Icon name={is_open ? 'expand_less' : 'expand_more'} size={14} className="text-muted-foreground shrink-0" />
                </button>

                {is_open && (
                  <div className="divide-y divide-border/40 border-t border-border">
                    {arg0_tbl.indicators.map((arg0_ind) => {
                      let preferred_arr = show_raw
                        ? (arg0_ind.srcMap.br_mitchell || arg0_ind.srcMap.wid || arg0_ind.srcMap.global_collaboratory || arg0_ind.srcMap.harmonised)
                        : (arg0_ind.srcMap.harmonised || arg0_ind.srcMap.wid || arg0_ind.srcMap.br_mitchell || arg0_ind.srcMap.global_collaboratory)
                      if (!preferred_arr || preferred_arr.length === 0)
                        return null

                      let eval_pt = evaluateRsnaSeriesAtYear(preferred_arr, Math.round(current_year), show_raw)
                      let dom_first = Number(preferred_arr[0]?.[0])
                      let dom_last = Number(preferred_arr[preferred_arr.length - 1]?.[0])
                      let src_tags: string[] = []
                      if (arg0_ind.srcMap.wid) src_tags.push('WID')
                      if (arg0_ind.srcMap.br_mitchell) src_tags.push('BRM')
                      if (arg0_ind.srcMap.global_collaboratory) src_tags.push('GC')
                      let source_display = (!show_raw && arg0_ind.srcMap.harmonised)
                        ? (t.rsna?.harmonised || 'Harmonised')
                        : src_tags.join('+')

                      let time_label = ''
                      if (!eval_pt) {
                        time_label = Number.isFinite(dom_first) && Number.isFinite(dom_last) ? `${dom_first}-${dom_last}` : ''
                      } else if (eval_pt.isInterpolated && eval_pt.interpFrom !== undefined && eval_pt.interpTo !== undefined) {
                        time_label = formatLocalisedString(t.rsna?.interpolatedRange || '£1£-£2£ interp.', eval_pt.interpFrom, eval_pt.interpTo)
                      } else if (eval_pt.isCarriedForward) {
                        time_label = formatLocalisedString(t.rsna?.carriedFromYear || 'from £1£', eval_pt.yearMatched)
                      } else {
                        time_label = String(eval_pt.yearMatched)
                      }

                      let row_key = `${arg0_tbl.bucketId}::${arg0_ind.id}`
                      let is_chart_open = expanded_ind_key === row_key
                      let is_mapped = arg0_tbl.bucketId === props.activeBucket && arg0_ind.id === props.activeIndicator

                      return (
                        <div key={arg0_ind.id} className="bg-background/30">
                          <div
                            onClick={() => set_expanded_ind_key(is_chart_open ? null : row_key)}
                            className="flex items-center justify-between gap-1.5 px-2 py-1 hover:bg-muted/30 cursor-pointer leading-tight"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="text-[11px] text-foreground truncate" title={arg0_ind.name}>
                                {arg0_ind.name}
                              </div>
                              <div className="text-[9px] text-muted-foreground font-mono truncate">
                                {time_label} · {source_display} {arg0_ind.unit ? `· ${arg0_ind.unit}` : ''}
                              </div>
                            </div>

                            <div className="flex items-center gap-1 shrink-0">
                              <span className={`font-mono font-bold text-[11px] mr-0.5 whitespace-nowrap ${eval_pt ? 'text-foreground' : 'text-muted-foreground/70'}`}>
                                {eval_pt ? formatRsnaNumber(eval_pt.value) : '-'}
                              </span>
                              {props.onOpenGlobalExplorer && (
                                <button
                                  type="button"
                                  title={t.rsna?.viewTerritoriesTable || 'Compare in National Accounts table'}
                                  onClick={(arg0_e) => {
                                    arg0_e.stopPropagation()
                                    props.onOpenGlobalExplorer!({
                                      bucket: arg0_tbl.bucketId,
                                      indicator: arg0_ind.id,
                                      tab: 'territories',
                                      territoryId: territory_id,
                                    })
                                  }}
                                  className={getRsnaActionButtonClass(false)}
                                >
                                  {t.rsna?.viewTables || 'View Tables'}
                                </button>
                              )}
                              {props.onMapIndicator && (
                                <button
                                  type="button"
                                  title={t.rsna?.showOnMap || 'Show on map'}
                                  onClick={(arg0_e) => {
                                    arg0_e.stopPropagation()
                                    let target_src: RsnaConfig['source'] | undefined = undefined
                                    if (active_source !== 'all') {
                                      if (meta.corpus === 'gc')
                                        target_src = 'global_collaboratory'
                                      else if (meta.corpus === 'wid')
                                        target_src = 'wid'
                                      else if (meta.corpus === 'brm' && (active_source === 'wid' || active_source === 'global_collaboratory'))
                                        target_src = show_raw ? 'br_mitchell' : 'harmonised'
                                    }
                                    let target_gran: RsnaConfig['granularity'] | undefined =
                                      meta.granularity === 'subadmin'
                                        ? 'subadmin'
                                        : meta.granularity === 'city'
                                          ? 'city'
                                          : meta.granularity === 'country'
                                            ? 'country'
                                            : undefined
                                    let series_domain = resolveSeriesActiveYearDomain(preferred_arr, meta.effective_envelope)
                                    props.onMapIndicator!(arg0_tbl.bucketId, arg0_ind.id, target_src, {
                                      granularity: target_gran,
                                      yearDomain: series_domain,
                                    })
                                  }}
                                  className={getRsnaActionButtonClass(is_mapped)}
                                >
                                  {is_mapped ? (t.rsna?.activeLabel || 'Active') : (t.rsna?.showOnMap || 'Show on map')}
                                </button>
                              )}
                            </div>
                          </div>

                          {is_chart_open && (
                            <RsnaIndicatorSparkline
                              currentYear={current_year}
                              showRaw={show_raw}
                              srcMap={arg0_ind.srcMap}
                            />
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })
        )}
      </div>
    </DraggableInfoPopup>
  )
}

export default RsnaTerritoryPanel
