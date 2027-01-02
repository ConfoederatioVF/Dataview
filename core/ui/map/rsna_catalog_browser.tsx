import React, { useEffect, useMemo, useState } from 'react'
import { DraggableInfoPopup } from '@ui/components/draggable_info_popup'
import { Icon } from '@ui/components/icon'
import { formatLocalisedString, useLocalisation } from '@localisation'
import { formatRsnaNumber, getRsnaActionButtonClass, type MapRsnaIndicatorOptions, type RsnaConfig, type RsnaDatasetMode } from './use_rsna_layer'

export interface RsnaCatalogBrowserProps {
  catalog: any | null
  config: RsnaConfig
  currentYear: number
  highlightTerritoryId?: string | null
  initialBucket?: string | null
  initialIndicator?: string | null
  initialTab?: 'catalog' | 'territories'
  isOpen: boolean
  navigationNonce?: number
  onChangeSource?: (arg0_source: RsnaDatasetMode) => void
  onClose: () => void
  onOpenTerritory?: (arg0_id: string, arg1_screen?: { x: number; y: number } | null, arg2_label?: string, arg3_source_label?: string, arg4_focus?: { bucket?: string; indicator?: string }) => void
  onSelectIndicator: (
    arg0_bucket: string,
    arg1_indicator: string,
    arg2_source?: RsnaConfig['source'],
    arg3_options?: MapRsnaIndicatorOptions
  ) => void
  sidebarWidth?: number
}

/**
 * Formats short source badge tags from raw dataset keys.
 *
 * @param {string[]} arg0_sources
 *
 * @returns {string[]}
 */
function formatSourceTags (arg0_sources?: string[]): string[] {
  let out: string[] = []
  let arr = Array.isArray(arg0_sources) ? arg0_sources : []
  if (arr.includes('br_mitchell')) out.push('BRM')
  if (arr.includes('wid')) out.push('WID')
  if (arr.includes('global_collaboratory')) out.push('GC')
  return out
}

/**
 * Draggable floating 3-pane scrollable window for discovering rSNA sections, econometric tables, and indicators.
 *
 * @param {RsnaCatalogBrowserProps} arg0_props
 *
 * @returns {React.ReactElement | null}
 */
export let RsnaCatalogBrowser: React.FC<RsnaCatalogBrowserProps> = function (arg0_props) {
  //Convert from parameters
  let catalog = arg0_props.catalog
  let config = arg0_props.config
  let highlight_territory_id = arg0_props.highlightTerritoryId || null
  let is_open = arg0_props.isOpen
  let on_change_source = arg0_props.onChangeSource
  let on_close = arg0_props.onClose
  let on_open_territory = arg0_props.onOpenTerritory
  let on_select_indicator = arg0_props.onSelectIndicator
  let sidebar_width = arg0_props.sidebarWidth
  let source_filter: RsnaDatasetMode = config.source || 'harmonised'

  //Declare local instance variables
  let [active_section, set_active_section] = useState<string>('ALL')
  let [search_query, set_search_query] = useState<string>('')
  let [selected_indicator_id, set_selected_indicator_id] = useState<string>(config.indicator)
  let [selected_table_id, set_selected_table_id] = useState<string>(config.bucket)
  let [territory_dir, set_territory_dir] = useState<any[]>([])
  let [territory_mode, set_territory_mode] = useState<'ranking' | 'directory'>('ranking')
  let [territory_slice, set_territory_slice] = useState<any | null>(null)
  let [territory_sort, set_territory_sort] = useState<{ dir: 'asc' | 'desc'; key: 'buckets' | 'name' | 'source' | 'value' }>({ dir: 'desc', key: 'value' })
  let [view_mode, set_view_mode] = useState<'catalog' | 'territories'>(arg0_props.initialTab || 'catalog')
  let { t } = useLocalisation()

  useEffect(() => {
    if (!is_open)
      return
    if (arg0_props.navigationNonce) {
      if (arg0_props.initialTab)
        set_view_mode(arg0_props.initialTab)
      if (arg0_props.initialBucket)
        set_selected_table_id(arg0_props.initialBucket)
      if (arg0_props.initialIndicator)
        set_selected_indicator_id(arg0_props.initialIndicator)
      if (arg0_props.initialTab === 'territories')
        set_territory_mode(arg0_props.initialIndicator ? 'ranking' : 'directory')
      return
    }
    if (config.bucket)
      set_selected_table_id(config.bucket)
    if (config.indicator)
      set_selected_indicator_id(config.indicator)
  }, [is_open, arg0_props.navigationNonce, arg0_props.initialTab, arg0_props.initialBucket, arg0_props.initialIndicator, config.bucket, config.indicator])

  let all_tables = useMemo(() => {
    if (!catalog?.groups)
      return [] as any[]
    let list: any[] = []
    let group_entries = Object.values(catalog.groups) as any[][]
    for (let i = 0; i < group_entries.length; i++) {
      let arr = group_entries[i]
      if (Array.isArray(arr)) {
        for (let k = 0; k < arr.length; k++)
          list.push(arr[k])
      }
    }
    return list
  }, [catalog])

  let sections_list = useMemo(() => {
    if (Array.isArray(catalog?.sections) && catalog.sections.length > 0)
      return catalog.sections as Array<{ id: string; name: string; table_count: number }>
    let seen = new Map<string, { id: string; name: string; table_count: number }>()
    for (let i = 0; i < all_tables.length; i++) {
      let tbl = all_tables[i]
      let sid = tbl.section_id || 'OTHER'
      let sname = tbl.section_name || sid
      let prev = seen.get(sid)
      if (prev)
        prev.table_count += 1
      else
        seen.set(sid, { id: sid, name: sname, table_count: 1 })
    }
    return Array.from(seen.values())
  }, [catalog, all_tables])

  let source_filtered_tables = useMemo(() => {
    if (source_filter === 'all')
      return all_tables
    if (source_filter === 'harmonised')
      return all_tables.filter((arg0_t) => !String(arg0_t.id || '').startsWith('WID_') && !String(arg0_t.id || '').startsWith('GC_'))
    return all_tables.filter((arg0_t) => Array.isArray(arg0_t.sources) && arg0_t.sources.includes(source_filter))
  }, [all_tables, source_filter])

  let filtered_tables = useMemo(() => {
    let q = search_query.trim().toLowerCase()
    let rows = source_filtered_tables.filter((arg0_t) => {
      if (active_section !== 'ALL' && (arg0_t.section_id || 'OTHER') !== active_section)
        return false
      if (!q)
        return true
      if (String(arg0_t.name || '').toLowerCase().includes(q) || String(arg0_t.section_name || '').toLowerCase().includes(q))
        return true
      let inds = Array.isArray(arg0_t.indicators) ? arg0_t.indicators : []
      for (let i = 0; i < inds.length; i++) {
        if (String(inds[i].name || '').toLowerCase().includes(q) || String(inds[i].unit || '').toLowerCase().includes(q))
          return true
      }
      return false
    })
    rows.sort((arg0_a, arg1_b) =>
      String(arg0_a.name || '').localeCompare(String(arg1_b.name || ''))
    )
    return rows
  }, [source_filtered_tables, active_section, search_query])

  let active_table = useMemo(() => {
    return filtered_tables.find((arg0_t) => arg0_t.id === selected_table_id)
      || filtered_tables[0]
      || null
  }, [filtered_tables, selected_table_id])

  let filtered_indicators = useMemo(() => {
    if (!active_table)
      return [] as any[]
    let inds: any[] = Array.isArray(active_table.indicators) ? active_table.indicators : []
    let q = search_query.trim().toLowerCase()
    let table_matches = Boolean(q && String(active_table.name || '').toLowerCase().includes(q))
    let out = inds.filter((arg0_ind) => {
      if (source_filter !== 'all' && source_filter !== 'harmonised') {
        if (Array.isArray(arg0_ind.sources) && !arg0_ind.sources.includes(source_filter))
          return false
      }
      if (!q || table_matches)
        return true
      return String(arg0_ind.name || '').toLowerCase().includes(q) || String(arg0_ind.unit || '').toLowerCase().includes(q)
    })
    out.sort((arg0_a, arg1_b) =>
      (arg1_b.territory_count || 0) - (arg0_a.territory_count || 0) || String(arg0_a.name || '').localeCompare(String(arg1_b.name || ''))
    )
    return out
  }, [active_table, search_query, source_filter])

  let effective_table_id = selected_table_id || active_table?.id || config.bucket
  let effective_ind_id = useMemo(() => {
    let all_inds = all_tables.find((arg0_t) => arg0_t.id === effective_table_id)?.indicators || []
    if (selected_indicator_id && all_inds.some((arg0_i: any) => arg0_i.id === selected_indicator_id))
      return selected_indicator_id
    if (config.bucket === effective_table_id && config.indicator)
      return config.indicator
    return all_inds[0]?.id || config.indicator
  }, [all_tables, effective_table_id, selected_indicator_id, config.bucket, config.indicator])

  useEffect(() => {
    if (!is_open || view_mode !== 'territories' || territory_dir.length > 0)
      return
    let active = true
    fetch('/api/rsna/territories')
      .then((arg0_r) => (arg0_r.ok ? arg0_r.json() : null))
      .then((arg0_d) => {
        if (active && Array.isArray(arg0_d?.territories))
          set_territory_dir(arg0_d.territories)
      })
      .catch(() => {})
    return () => { active = false }
  }, [is_open, view_mode, territory_dir.length])

  useEffect(() => {
    if (!is_open || view_mode !== 'territories' || territory_mode !== 'ranking' || !effective_table_id || !effective_ind_id)
      return
    let active = true
    let url = `/api/rsna/slice?section=${encodeURIComponent(effective_table_id)}&indicator=${encodeURIComponent(effective_ind_id)}&year=${Math.round(arg0_props.currentYear)}&source=${encodeURIComponent(source_filter)}`
    fetch(url)
      .then((arg0_r) => (arg0_r.ok ? arg0_r.json() : null))
      .then((arg0_d) => {
        if (active && arg0_d)
          set_territory_slice(arg0_d)
      })
      .catch(() => {})
    return () => { active = false }
  }, [is_open, view_mode, territory_mode, effective_table_id, effective_ind_id, arg0_props.currentYear, source_filter])

  let territory_by_id = useMemo(() => {
    let map = new Map<string, any>()
    for (let i = 0; i < territory_dir.length; i++)
      map.set(territory_dir[i].id, territory_dir[i])
    return map
  }, [territory_dir])

  let ranking_rows = useMemo(() => {
    let q = search_query.trim().toLowerCase()
    let vals = territory_slice?.values || {}
    let out: any[] = []
    for (let [tid, rec] of Object.entries<any>(vals)) {
      let tr = territory_by_id.get(tid)
      let name = tr?.name || tid
      let src_badge = tr?.short_source_label || (tid.startsWith('brm_') ? 'BRM' : (tid.startsWith('wid_') ? 'WID' : (tid.startsWith('gc_') ? 'GC' : '')))
      if (q && !name.toLowerCase().includes(q) && !src_badge.toLowerCase().includes(q) && !tid.toLowerCase().includes(q))
        continue
      out.push({
        bucket_count: tr?.bucket_count || 0,
        id: tid,
        interp_from: rec.interp_from,
        interp_to: rec.interp_to,
        is_carried_forward: Boolean(rec.is_carried_forward),
        is_fallback: Boolean(rec.is_fallback),
        is_interpolated: Boolean(rec.is_interpolated),
        fallback_region_name: rec.fallback_region_name,
        name: name,
        short_source_label: src_badge,
        source: rec.source,
        value: Number(rec.value),
        year_matched: rec.year_matched,
      })
    }
    let dir_mult = territory_sort.dir === 'asc' ? 1 : -1
    out.sort((arg0_a, arg1_b) => {
      if (territory_sort.key === 'name')
        return arg0_a.name.localeCompare(arg1_b.name)*dir_mult
      if (territory_sort.key === 'source')
        return arg0_a.short_source_label.localeCompare(arg1_b.short_source_label)*dir_mult || (arg1_b.value - arg0_a.value)
      return (arg0_a.value - arg1_b.value)*dir_mult || arg0_a.name.localeCompare(arg1_b.name)
    })
    return out
  }, [territory_slice, territory_by_id, search_query, territory_sort])

  let directory_rows = useMemo(() => {
    let q = search_query.trim().toLowerCase()
    let out = territory_dir.filter((arg0_tr) => {
      if (source_filter === 'harmonised' || source_filter === 'br_mitchell') {
        if (arg0_tr.corpus !== 'brm')
          return false
      } else if (source_filter === 'wid') {
        if (arg0_tr.corpus !== 'wid')
          return false
      } else if (source_filter === 'global_collaboratory') {
        if (arg0_tr.corpus !== 'gc')
          return false
      }
      if (!q)
        return true
      return String(arg0_tr.name || '').toLowerCase().includes(q)
        || String(arg0_tr.mask_source_label || '').toLowerCase().includes(q)
        || String(arg0_tr.id || '').toLowerCase().includes(q)
    })
    let dir_mult = territory_sort.dir === 'asc' ? 1 : -1
    out.sort((arg0_a, arg1_b) => {
      if (territory_sort.key === 'buckets')
        return ((arg0_a.bucket_count || 0) - (arg1_b.bucket_count || 0))*dir_mult
      if (territory_sort.key === 'source')
        return String(arg0_a.short_source_label || '').localeCompare(String(arg1_b.short_source_label || ''))*dir_mult
      return String(arg0_a.name || '').localeCompare(String(arg1_b.name || ''))*dir_mult
    })
    return out
  }, [territory_dir, source_filter, search_query, territory_sort])

  let active_ind_name = all_tables.find((arg0_t) => arg0_t.id === effective_table_id)?.indicators?.find((arg0_i: any) => arg0_i.id === effective_ind_id)?.name
    || territory_slice?.indicator_name
    || effective_ind_id
  let active_tbl_name = all_tables.find((arg0_t) => arg0_t.id === effective_table_id)?.name || effective_table_id

  if (!is_open)
    return null

  let toggle_sort = function (arg0_key: 'buckets' | 'name' | 'source' | 'value') {
    set_territory_sort((arg0_prev) => {
      if (arg0_prev.key === arg0_key)
        return { dir: arg0_prev.dir === 'asc' ? 'desc' : 'asc', key: arg0_key }
      let def_dir: 'asc' | 'desc' = (arg0_key === 'value' || arg0_key === 'buckets') ? 'desc' : 'asc'
      return { dir: def_dir, key: arg0_key }
    })
  }

  let source_tabs: { id: 'all' | 'harmonised' | 'br_mitchell' | 'wid' | 'global_collaboratory'; label: string }[] = [
    { id: 'all', label: t.rsna?.allSources || 'All Datasets' },
    { id: 'harmonised', label: t.rsna?.harmonised || 'Harmonised' },
    { id: 'br_mitchell', label: t.rsna?.brMitchell || 'BR Mitchell' },
    { id: 'wid', label: t.rsna?.wid || 'WID' },
    { id: 'global_collaboratory', label: t.rsna?.globalCollaboratory || 'Global Collaboratory' },
  ]

  let header_el = (
    <div className="flex items-center justify-between gap-3 px-3 py-2 border-b border-border/70 bg-muted/20 shrink-0">
      <div className="flex items-center gap-2 min-w-0">
        <div className="w-7 h-7 border border-border bg-muted/40 flex items-center justify-center shrink-0">
          <Icon name="menu_book" className="text-foreground text-sm" />
        </div>
        <div className="min-w-0">
          <h3 className="text-sm font-bold text-foreground truncate">
            {t.rsna?.browserTitle || 'Accounts Explorer'}
          </h3>
          <div className="text-[10px] text-muted-foreground font-mono truncate">
            {filtered_tables.length} {t.rsna?.tablesLabel || 'Tables'} · {arg0_props.currentYear}
          </div>
        </div>
      </div>

      <button
        type="button"
        onClick={on_close}
        className="p-1 border border-border/60 text-muted-foreground hover:text-foreground hover:border-[rgb(200,40,40)] cursor-pointer transition-colors shrink-0"
        title="Close"
      >
        <Icon name="close" className="text-sm" />
      </button>
    </div>
  )

  //Return statement
  return (
    <DraggableInfoPopup
      id="dataview-rsna-catalog-browser"
      centerOnScreen={true}
      className="animate-in fade-in-0 zoom-in-95 duration-150"
      defaultHeight={560}
      defaultWidth={880}
      focusPulse={arg0_props.navigationNonce}
      header={header_el}
      maxHeight={820}
      minHeight={360}
      minWidth={520}
      sidebarWidth={sidebar_width}
    >

        {/* View Switcher, Search & Dataset Filter Toolbar */}
        <div className="px-3 py-1.5 border-b border-border/60 bg-background/50 space-y-1.5 shrink-0">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => set_view_mode('catalog')}
                className={`px-2 py-0.5 text-[11px] font-medium border cursor-pointer flex items-center gap-1.5 transition-colors ${view_mode === 'catalog'
                  ? 'border-[rgb(200,40,40)] bg-[rgb(200,40,40)]/20 text-foreground'
                  : 'border-border/60 text-muted-foreground hover:text-foreground bg-card/40'
                  }`}
              >
                <Icon name="menu_book" size={13} />
                <span>{t.rsna?.tablesIndicatorsTab || 'Tables & Indicators'}</span>
              </button>
              <button
                type="button"
                onClick={() => set_view_mode('territories')}
                className={`px-2 py-0.5 text-[11px] font-medium border cursor-pointer flex items-center gap-1.5 transition-colors ${view_mode === 'territories'
                  ? 'border-[rgb(200,40,40)] bg-[rgb(200,40,40)]/20 text-foreground'
                  : 'border-border/60 text-muted-foreground hover:text-foreground bg-card/40'
                  }`}
              >
                <Icon name="table_chart" size={13} />
                <span>{t.rsna?.nationalAccountsTab || 'National Accounts'}</span>
              </button>
            </div>

            {view_mode === 'territories' && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    set_territory_mode('ranking')
                    set_territory_sort({ dir: 'desc', key: 'value' })
                  }}
                  className={`px-2 py-0.5 text-[10px] font-medium border cursor-pointer transition-colors ${territory_mode === 'ranking'
                    ? 'border-[rgb(200,40,40)] bg-[rgb(200,40,40)]/20 text-foreground'
                    : 'border-border/60 text-muted-foreground hover:text-foreground'
                    }`}
                >
                  {t.rsna?.indicatorRanking || 'Indicator Ranking'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    set_territory_mode('directory')
                    set_territory_sort({ dir: 'asc', key: 'name' })
                  }}
                  className={`px-2 py-0.5 text-[10px] font-medium border cursor-pointer transition-colors ${territory_mode === 'directory'
                    ? 'border-[rgb(200,40,40)] bg-[rgb(200,40,40)]/20 text-foreground'
                    : 'border-border/60 text-muted-foreground hover:text-foreground'
                    }`}
                >
                  {t.rsna?.allPolities || 'All Polities'} ({directory_rows.length})
                </button>
              </div>
            )}
          </div>

          <div className="relative flex items-center">
            <Icon name="search" size={13} className="text-muted-foreground absolute left-2.5 pointer-events-none" />
            <input
              type="text"
              value={search_query}
              onChange={(arg0_e) => {
                set_search_query(arg0_e.target.value)
              }}
              placeholder={t.rsna?.searchCatalogPlaceholder || 'Search sections, tables, commodities, or indicators...'}
              className="w-full h-7 pl-8 pr-8 bg-card border border-border text-foreground text-xs focus:outline-none focus:border-[rgb(200,40,40)]"
            />
            {search_query && (
              <button
                type="button"
                onClick={() => {
                  set_search_query('')
                }}
                className="absolute right-2 text-muted-foreground hover:text-foreground cursor-pointer"
              >
                <Icon name="close" size={13} />
              </button>
            )}
          </div>

          <div className="flex items-center gap-1 overflow-x-auto custom-scrollbar">
            {source_tabs.map((arg0_tab) => {
              let is_active = source_filter === arg0_tab.id
              return (
                <button
                  key={arg0_tab.id}
                  type="button"
                  onClick={() => {
                    if (on_change_source)
                      on_change_source(arg0_tab.id)
                  }}
                  className={`px-2 py-0.5 text-[10px] font-medium border cursor-pointer shrink-0 transition-colors ${is_active
                    ? 'border-[rgb(200,40,40)] bg-[rgb(200,40,40)]/20 text-foreground'
                    : 'border-border/60 text-muted-foreground hover:text-foreground bg-card/40'
                    }`}
                >
                  {arg0_tab.label}
                </button>
              )
            })}
          </div>
        </div>

        {view_mode === 'territories' ? (
          <div className="flex-1 min-h-0 flex flex-col bg-background/20">
            <div className="px-3 py-1.5 border-b border-border/50 flex items-center justify-between gap-2 text-[10px] bg-muted/10 shrink-0">
              <div className="min-w-0 truncate text-muted-foreground">
                {territory_mode === 'ranking' ? (
                  <>
                    <span className="font-semibold text-foreground">{active_tbl_name}</span>
                    <span> · </span>
                    <span className="text-foreground font-semibold">{active_ind_name}</span>
                    {territory_slice?.unit && (
                      <span className="font-mono ml-1.5">({territory_slice.unit})</span>
                    )}
                  </>
                ) : (
                  <span className="font-semibold text-foreground">{t.rsna?.allPolities || 'All Polities'}</span>
                )}
              </div>
              <span className="font-mono text-muted-foreground shrink-0">
                {territory_mode === 'ranking' ? ranking_rows.length : directory_rows.length} {t.rsna?.countries || 'Polities'}
              </span>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar">
              {territory_mode === 'ranking' ? (
                <table className="w-full text-left border-collapse text-[11px] leading-tight">
                  <thead className="sticky top-0 z-10 bg-card border-b border-border text-[10px] uppercase tracking-wider text-muted-foreground whitespace-nowrap">
                    <tr>
                      <th className="py-1 px-2 w-9 font-mono">#</th>
                      <th className="py-1 px-2">
                        <button type="button" onClick={() => toggle_sort('name')} className="hover:text-foreground cursor-pointer font-bold uppercase tracking-wider">
                          {t.rsna?.countries || 'Polities'} {territory_sort.key === 'name' ? (territory_sort.dir === 'asc' ? '↑' : '↓') : ''}
                        </button>
                      </th>
                      <th className="py-1 px-2 w-16">
                        <button type="button" onClick={() => toggle_sort('source')} className="hover:text-foreground cursor-pointer font-bold uppercase tracking-wider">
                          {t.rsna?.datasetLabel || 'Dataset'} {territory_sort.key === 'source' ? (territory_sort.dir === 'asc' ? '↑' : '↓') : ''}
                        </button>
                      </th>
                      <th className="py-1 px-2 w-24 text-right font-bold uppercase tracking-wider">
                        {t.rsna?.yearLabel || 'Year'}
                      </th>
                      <th className="py-1 px-2 w-24 text-right">
                        <button type="button" onClick={() => toggle_sort('value')} className="hover:text-foreground cursor-pointer font-bold uppercase tracking-wider">
                          {t.rsna?.valueLabel || 'Value'} ({arg0_props.currentYear}) {territory_sort.key === 'value' ? (territory_sort.dir === 'asc' ? '↑' : '↓') : ''}
                        </button>
                      </th>
                      <th className="py-1 px-2 w-[86px] text-right" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/35">
                    {ranking_rows.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="p-5 text-center text-xs text-muted-foreground">
                          {t.rsna?.noTablesFound || 'No matching econometric tables or indicators.'}
                        </td>
                      </tr>
                    ) : (
                      ranking_rows.map((arg0_row, arg1_idx) => {
                        let is_hl = highlight_territory_id === arg0_row.id
                        let interp_txt = ''
                        if (arg0_row.is_interpolated && arg0_row.interp_from !== undefined && arg0_row.interp_to !== undefined)
                          interp_txt = formatLocalisedString(t.rsna?.interpolatedRange || '£1£-£2£ interp.', arg0_row.interp_from, arg0_row.interp_to)
                        else if (arg0_row.is_carried_forward && arg0_row.year_matched)
                          interp_txt = formatLocalisedString(t.rsna?.carriedFromYear || 'from £1£', arg0_row.year_matched)
                        else if (arg0_row.year_matched)
                          interp_txt = String(arg0_row.year_matched)
                        let fb_label = (arg0_row.is_fallback && arg0_row.fallback_region_name)
                          ? formatLocalisedString(t.rsna?.regionalFallback || 'Regional fallback: £1£', arg0_row.fallback_region_name)
                          : ''

                        return (
                          <tr
                            key={arg0_row.id}
                            onClick={(arg0_e) => {
                              if (on_open_territory)
                                on_open_territory(arg0_row.id, { x: arg0_e.clientX, y: arg0_e.clientY }, arg0_row.name, arg0_row.short_source_label, { bucket: effective_table_id, indicator: effective_ind_id })
                            }}
                            className={`cursor-pointer transition-colors even:bg-muted/10 ${is_hl
                              ? 'bg-[rgb(200,40,40)]/20 border-l-2 border-[rgb(200,40,40)]'
                              : 'hover:bg-muted/35'
                              }`}
                          >
                            <td className="py-0.5 px-2 font-mono text-[10px] text-muted-foreground whitespace-nowrap">{arg1_idx + 1}</td>
                            <td className="py-0.5 px-2 max-w-[300px]">
                              <div className="truncate text-foreground font-medium" title={fb_label ? `${arg0_row.name} (${fb_label})` : arg0_row.name}>
                                <span>{arg0_row.name}</span>
                                {fb_label && <span className="text-[10px] text-muted-foreground ml-1.5">· {arg0_row.fallback_region_name}</span>}
                              </div>
                            </td>
                            <td className="py-0.5 px-2 font-mono text-[10px] text-muted-foreground whitespace-nowrap">{arg0_row.short_source_label}</td>
                            <td className="py-0.5 px-2 font-mono text-[10px] text-muted-foreground text-right whitespace-nowrap">{interp_txt}</td>
                            <td className="py-0.5 px-2 font-mono font-bold text-foreground text-right whitespace-nowrap">{formatRsnaNumber(arg0_row.value)}</td>
                            <td className="py-0.5 px-2 text-right whitespace-nowrap">
                              <span className={getRsnaActionButtonClass(false)}>
                                {t.rsna?.viewTables || 'View Tables'}
                              </span>
                            </td>
                          </tr>
                        )
                      })
                    )}
                  </tbody>
                </table>
              ) : (
                <table className="w-full text-left border-collapse text-[11px] leading-tight">
                  <thead className="sticky top-0 z-10 bg-card border-b border-border text-[10px] uppercase tracking-wider text-muted-foreground whitespace-nowrap">
                    <tr>
                      <th className="py-1 px-2">
                        <button type="button" onClick={() => toggle_sort('name')} className="hover:text-foreground cursor-pointer font-bold uppercase tracking-wider">
                          {t.rsna?.countries || 'Polities'} {territory_sort.key === 'name' ? (territory_sort.dir === 'asc' ? '↑' : '↓') : ''}
                        </button>
                      </th>
                      <th className="py-1 px-2 w-20">{t.rsna?.scopeLabel || 'Scope'}</th>
                      <th className="py-1 px-2 w-16">
                        <button type="button" onClick={() => toggle_sort('source')} className="hover:text-foreground cursor-pointer font-bold uppercase tracking-wider">
                          {t.rsna?.datasetLabel || 'Dataset'} {territory_sort.key === 'source' ? (territory_sort.dir === 'asc' ? '↑' : '↓') : ''}
                        </button>
                      </th>
                      <th className="py-1 px-2 w-24 font-mono">{t.rsna?.domainLabel || 'Domain'}</th>
                      <th className="py-1 px-2 w-16 text-right">
                        <button type="button" onClick={() => toggle_sort('buckets')} className="hover:text-foreground cursor-pointer font-bold uppercase tracking-wider">
                          {t.rsna?.tablesLabel || 'Tables'} {territory_sort.key === 'buckets' ? (territory_sort.dir === 'asc' ? '↑' : '↓') : ''}
                        </button>
                      </th>
                      <th className="py-1 px-2 w-[86px] text-right" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/35">
                    {directory_rows.map((arg0_tr) => {
                      let is_hl = highlight_territory_id === arg0_tr.id
                      let dom = Array.isArray(arg0_tr.data_year_domain) ? `${arg0_tr.data_year_domain[0]}-${arg0_tr.data_year_domain[1]}` : ''
                      return (
                        <tr
                          key={arg0_tr.id}
                          onClick={(arg0_e) => {
                            if (on_open_territory)
                              on_open_territory(arg0_tr.id, { x: arg0_e.clientX, y: arg0_e.clientY }, arg0_tr.name, arg0_tr.short_source_label, { bucket: effective_table_id, indicator: effective_ind_id })
                          }}
                          className={`cursor-pointer transition-colors even:bg-muted/10 ${is_hl
                            ? 'bg-[rgb(200,40,40)]/20 border-l-2 border-[rgb(200,40,40)]'
                            : 'hover:bg-muted/35'
                            }`}
                        >
                          <td className="py-0.5 px-2 font-medium text-foreground truncate max-w-[280px]" title={arg0_tr.name}>{arg0_tr.name}</td>
                          <td className="py-0.5 px-2 text-[10px] text-muted-foreground whitespace-nowrap">{arg0_tr.granularity}</td>
                          <td className="py-0.5 px-2 font-mono text-[10px] text-muted-foreground whitespace-nowrap">{arg0_tr.short_source_label}</td>
                          <td className="py-0.5 px-2 font-mono text-[10px] text-muted-foreground whitespace-nowrap">{dom}</td>
                          <td className="py-0.5 px-2 text-right font-mono text-foreground whitespace-nowrap">{arg0_tr.bucket_count}</td>
                          <td className="py-0.5 px-2 text-right whitespace-nowrap">
                            <span className={getRsnaActionButtonClass(false)}>
                              {t.rsna?.viewTables || 'View Tables'}
                            </span>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        ) : (
        <div className="flex-1 min-h-0 grid grid-cols-12 divide-x divide-border/60">
          {/* Pane 1: Sections */}
          <div className="col-span-3 flex flex-col min-h-0 bg-muted/10">
            <div className="px-2.5 py-1.5 border-b border-border/50 text-[10px] font-bold uppercase tracking-wider text-muted-foreground shrink-0">
              {t.rsna?.sectionsLabel || 'Sections'} ({sections_list.length})
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar p-1 space-y-0.5">
              <button
                type="button"
                onClick={() => {
                  set_active_section('ALL')
                }}
                className={`w-full flex items-center justify-between px-2 py-1 text-left text-[11px] leading-tight font-medium border-l-2 cursor-pointer transition-colors ${active_section === 'ALL'
                  ? 'bg-[rgb(200,40,40)]/20 border-l-[rgb(200,40,40)] text-foreground'
                  : 'border-l-transparent text-foreground hover:bg-muted/40'
                  }`}
              >
                <span className="truncate">{t.rsna?.allSections || 'All Sections'}</span>
                <span className="font-mono text-[10px] text-muted-foreground shrink-0">{source_filtered_tables.length}</span>
              </button>

              {sections_list.map((arg0_sec) => {
                let sec_count = source_filtered_tables.filter((arg0_t) => (arg0_t.section_id || 'OTHER') === arg0_sec.id).length
                if (sec_count === 0)
                  return null
                let is_sec_active = active_section === arg0_sec.id
                return (
                  <button
                    key={arg0_sec.id}
                    type="button"
                    onClick={() => {
                      set_active_section(arg0_sec.id)
                    }}
                    className={`w-full flex items-center justify-between gap-1.5 px-2 py-1 text-left text-[11px] leading-tight font-medium border-l-2 cursor-pointer transition-colors ${is_sec_active
                      ? 'bg-[rgb(200,40,40)]/20 border-l-[rgb(200,40,40)] text-foreground'
                      : 'border-l-transparent text-foreground hover:bg-muted/40'
                      }`}
                  >
                    <span className="truncate" title={arg0_sec.name}>{arg0_sec.name}</span>
                    <span className="font-mono text-[10px] text-muted-foreground shrink-0">{sec_count}</span>
                  </button>
                )
              })}
            </div>
          </div>

          {/* Pane 2: Scrollable Tables */}
          <div className="col-span-4 flex flex-col min-h-0 bg-background/20">
            <div className="px-2.5 py-1.5 border-b border-border/50 flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-muted-foreground shrink-0">
              <span>{t.rsna?.tablesLabel || 'Tables'}</span>
              <span className="font-mono">{filtered_tables.length}</span>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar divide-y divide-border/35">
              {filtered_tables.length === 0 ? (
                <div className="p-4 text-center text-xs text-muted-foreground">
                  {t.rsna?.noTablesFound || 'No matching econometric tables or indicators.'}
                </div>
              ) : (
                filtered_tables.map((arg0_tbl) => {
                  let is_selected = active_table?.id === arg0_tbl.id
                  let badges = formatSourceTags(arg0_tbl.sources)
                  let yr_dom = Array.isArray(arg0_tbl.year_domain) ? `${arg0_tbl.year_domain[0]}-${arg0_tbl.year_domain[1]}` : ''
                  return (
                    <button
                      key={arg0_tbl.id}
                      type="button"
                      onClick={() => {
                        set_selected_table_id(arg0_tbl.id)
                      }}
                      className={`w-full px-2 py-1 text-left border-l-2 cursor-pointer transition-colors ${is_selected
                        ? 'bg-[rgb(200,40,40)]/20 border-l-[rgb(200,40,40)] text-foreground'
                        : 'border-l-transparent text-foreground hover:bg-muted/40'
                        }`}
                    >
                      <div className="text-[11px] leading-tight truncate font-medium text-foreground" title={arg0_tbl.name}>
                        {arg0_tbl.name}
                      </div>
                      <div className="mt-0.5 flex items-center justify-between gap-1 text-[9px] text-muted-foreground font-mono leading-none">
                        <span className="truncate">{badges.join('/')} {yr_dom ? `· ${yr_dom}` : ''}</span>
                        <span className="shrink-0">{arg0_tbl.indicators?.length || 0} ind · {arg0_tbl.territory_count || 0} masks</span>
                      </div>
                    </button>
                  )
                })
              )}
            </div>
          </div>

          {/* Pane 3: Scrollable Indicators */}
          <div className="col-span-5 flex flex-col min-h-0 bg-background/10">
            <div className="px-2.5 py-1.5 border-b border-border/50 flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-muted-foreground shrink-0">
              <span className="truncate">{active_table ? active_table.name : (t.rsna?.indicatorsLabel || 'Indicators')}</span>
              <span className="font-mono shrink-0">{filtered_indicators.length}</span>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar divide-y divide-border/35">
              {filtered_indicators.length === 0 ? (
                <div className="p-4 text-center text-xs text-muted-foreground">
                  {t.rsna?.noTablesFound || 'No matching econometric tables or indicators.'}
                </div>
              ) : (
                filtered_indicators.map((arg0_ind) => {
                  let is_mapped_ind = Boolean(active_table && active_table.id === config.bucket && arg0_ind.id === config.indicator)
                  let yr_dom = Array.isArray(arg0_ind.year_domain) ? `${arg0_ind.year_domain[0]}-${arg0_ind.year_domain[1]}` : ''
                  let src_tags = formatSourceTags(arg0_ind.sources)
                  return (
                    <button
                      key={arg0_ind.id}
                      type="button"
                      onClick={() => {
                        if (!active_table)
                          return
                        let raw_dom = (Array.isArray(arg0_ind.year_domain) && arg0_ind.year_domain.length === 2)
                          ? arg0_ind.year_domain
                          : (Array.isArray(active_table.year_domain) && active_table.year_domain.length === 2 ? active_table.year_domain : null)
                        let ind_domain: [number, number] | null = (raw_dom && Number.isFinite(Number(raw_dom[0])) && Number.isFinite(Number(raw_dom[1])))
                          ? [Number(raw_dom[0]), Number(raw_dom[1])]
                          : null
                        let ind_srcs: string[] = Array.isArray(arg0_ind.sources) ? arg0_ind.sources : []
                        let next_src: RsnaConfig['source'] | undefined = undefined
                        if (source_filter !== 'all' && ind_srcs.length > 0) {
                          let matches_curr = source_filter === 'harmonised'
                            ? ind_srcs.includes('br_mitchell')
                            : ind_srcs.includes(source_filter)
                          if (!matches_curr) {
                            if (ind_srcs.includes('global_collaboratory'))
                              next_src = 'global_collaboratory'
                            else if (ind_srcs.includes('wid'))
                              next_src = 'wid'
                            else if (ind_srcs.includes('br_mitchell'))
                              next_src = 'br_mitchell'
                          }
                        }
                        on_select_indicator(active_table.id, arg0_ind.id, next_src, {
                          yearDomain: ind_domain,
                        })
                      }}
                      className={`w-full px-2 py-1 flex items-center justify-between gap-2 text-left cursor-pointer transition-colors ${is_mapped_ind
                        ? 'bg-[rgb(200,40,40)]/20 border-l-2 border-[rgb(200,40,40)]'
                        : 'hover:bg-muted/35'
                        }`}
                    >
                      <div className="min-w-0 flex-1 leading-tight">
                        <div className="text-[11px] font-medium text-foreground truncate" title={arg0_ind.name}>
                          {arg0_ind.name}
                        </div>
                        <div className="text-[9px] text-muted-foreground font-mono truncate">
                          {arg0_ind.unit || 'units'} · {arg0_ind.territory_count || 0} masks {yr_dom ? `· ${yr_dom}` : ''} {src_tags.length > 0 ? `· ${src_tags.join('+')}` : ''}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <span
                          role="button"
                          tabIndex={0}
                          title={t.rsna?.viewTerritoriesTable || 'Compare in National Accounts table'}
                          onClick={(arg0_e) => {
                            arg0_e.stopPropagation()
                            if (active_table) {
                              set_selected_table_id(active_table.id)
                              set_selected_indicator_id(arg0_ind.id)
                              set_territory_mode('ranking')
                              set_view_mode('territories')
                            }
                          }}
                          className={getRsnaActionButtonClass(false)}
                        >
                          {t.rsna?.viewTables || 'View Tables'}
                        </span>
                        <span className={getRsnaActionButtonClass(is_mapped_ind)}>
                          {is_mapped_ind ? (t.rsna?.activeLabel || 'Active') : (t.rsna?.showOnMap || 'Show on map')}
                        </span>
                      </div>
                    </button>
                  )
                })
              )}
            </div>
          </div>
        </div>
        )}
    </DraggableInfoPopup>
  )
}

export default RsnaCatalogBrowser
