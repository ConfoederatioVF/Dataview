import React, { useEffect, useMemo, useState } from 'react'
import { Icon } from '@ui/components/icon'
import { formatLocalisedString, useLocalisation } from '@localisation'
import type { RsnaConfig, RsnaDatasetMode } from './use_rsna_layer'

export interface RsnaCatalogBrowserProps {
  activeIndicatorName?: string
  activeTableName?: string
  catalog: any | null
  config: RsnaConfig
  currentYear: number
  isOpen: boolean
  onChangeSource?: (arg0_source: RsnaDatasetMode) => void
  onClose: () => void
  onOpen?: () => void
  onSelectIndicator: (arg0_bucket: string, arg1_indicator: string, arg2_source?: RsnaConfig['source']) => void
}

let TABLES_PER_PAGE = 8
let INDICATORS_PER_PAGE = 10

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
 * Floating 3-pane paginated catalog browser for discovering rSNA sections, econometric tables, and clean indicators.
 *
 * @param {RsnaCatalogBrowserProps} arg0_props
 *
 * @returns {React.ReactElement | null}
 */
export let RsnaCatalogBrowser: React.FC<RsnaCatalogBrowserProps> = function (arg0_props) {
  //Convert from parameters
  let active_indicator_name = arg0_props.activeIndicatorName
  let active_table_name = arg0_props.activeTableName
  let catalog = arg0_props.catalog
  let config = arg0_props.config
  let is_open = arg0_props.isOpen
  let on_change_source = arg0_props.onChangeSource
  let on_close = arg0_props.onClose
  let on_open = arg0_props.onOpen
  let on_select_indicator = arg0_props.onSelectIndicator
  let source_filter: RsnaDatasetMode = config.source || 'harmonised'

  //Declare local instance variables
  let [active_section, set_active_section] = useState<string>('ALL')
  let [indicator_page, set_indicator_page] = useState<number>(1)
  let [search_query, set_search_query] = useState<string>('')
  let [selected_table_id, set_selected_table_id] = useState<string>(config.bucket)
  let [table_page, set_table_page] = useState<number>(1)
  let { t } = useLocalisation()

  useEffect(() => {
    if (is_open && config.bucket)
      set_selected_table_id(config.bucket)
  }, [is_open, config.bucket])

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
    rows.sort((arg0_a, arg1_b) => {
      if (arg0_a.id === config.bucket) return -1
      if (arg1_b.id === config.bucket) return 1
      return String(arg0_a.name || '').localeCompare(String(arg1_b.name || ''))
    })
    return rows
  }, [source_filtered_tables, active_section, search_query, config.bucket])

  let total_table_pages = Math.max(1, Math.ceil(filtered_tables.length / TABLES_PER_PAGE))
  let safe_table_page = Math.min(table_page, total_table_pages)
  let paged_tables = useMemo(() => {
    let start = (safe_table_page - 1) * TABLES_PER_PAGE
    return filtered_tables.slice(start, start + TABLES_PER_PAGE)
  }, [filtered_tables, safe_table_page])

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
    out.sort((arg0_a, arg1_b) => {
      if (active_table.id === config.bucket) {
        if (arg0_a.id === config.indicator) return -1
        if (arg1_b.id === config.indicator) return 1
      }
      return (arg1_b.territory_count || 0) - (arg0_a.territory_count || 0) || String(arg0_a.name || '').localeCompare(String(arg1_b.name || ''))
    })
    return out
  }, [active_table, search_query, source_filter, config.bucket, config.indicator])

  let total_ind_pages = Math.max(1, Math.ceil(filtered_indicators.length / INDICATORS_PER_PAGE))
  let safe_ind_page = Math.min(indicator_page, total_ind_pages)
  let paged_indicators = useMemo(() => {
    let start = (safe_ind_page - 1) * INDICATORS_PER_PAGE
    return filtered_indicators.slice(start, start + INDICATORS_PER_PAGE)
  }, [filtered_indicators, safe_ind_page])

  if (!is_open) {
    if (!on_open)
      return null
    let pill_ind = active_indicator_name || catalog?.indicator_meta?.[config.bucket]?.[config.indicator]?.name || config.indicator
    let pill_tbl = active_table_name || catalog?.bucket_meta?.[config.bucket]?.name || config.bucket
    let mode_badge = source_filter === 'all'
      ? (t.rsna?.allShort || 'All')
      : source_filter === 'harmonised'
        ? (t.rsna?.harmonised || 'Harmonised')
        : source_filter === 'br_mitchell'
          ? 'BRM'
          : source_filter === 'wid'
            ? 'WID'
            : 'GC'
    return (
      <button
        id="dataview-rsna-browser-pill"
        type="button"
        onClick={on_open}
        className="fixed top-3 right-[64px] z-20 max-w-[360px] flex items-center gap-2 px-3 py-1.5 bg-card/90 backdrop-blur-md border border-border/80 hover:border-[rgb(200,40,40)] shadow-lg text-foreground cursor-pointer transition-colors font-sans select-none"
        title={t.rsna?.browseTables || 'Browse Tables & Indicators'}
      >
        <Icon name="menu_book" className="text-sm text-[rgb(200,40,40)] shrink-0" />
        <div className="min-w-0 text-left">
          <div className="text-[11px] font-bold text-foreground truncate">{pill_ind}</div>
          <div className="text-[9px] text-muted-foreground font-mono truncate">{mode_badge} · {pill_tbl}</div>
        </div>
        <span className="px-1.5 py-0.5 text-[9px] font-bold bg-[rgb(200,40,40)] text-white shrink-0">
          {t.rsna?.tablesLabel || 'Tables'}
        </span>
      </button>
    )
  }

  let source_tabs: { id: 'all' | 'harmonised' | 'br_mitchell' | 'wid' | 'global_collaboratory'; label: string }[] = [
    { id: 'all', label: t.rsna?.allSources || 'All Datasets' },
    { id: 'harmonised', label: t.rsna?.harmonised || 'Harmonised' },
    { id: 'br_mitchell', label: t.rsna?.brMitchell || 'BR Mitchell' },
    { id: 'wid', label: t.rsna?.wid || 'WID' },
    { id: 'global_collaboratory', label: t.rsna?.globalCollaboratory || 'Global Collaboratory' },
  ]

  //Return statement
  return (
    <div
      id="dataview-rsna-catalog-browser"
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/45 backdrop-blur-[2px] p-4 pointer-events-auto font-sans select-none"
      onClick={on_close}
    >
      <div
        className="w-[880px] max-w-[calc(100vw-32px)] h-[560px] max-h-[calc(100vh-96px)] flex flex-col bg-card/95 backdrop-blur-md border border-border shadow-2xl text-foreground animate-in fade-in-0 zoom-in-95 duration-150"
        onClick={(arg0_e) => arg0_e.stopPropagation()}
      >
        {/* Header Bar */}
        <div className="flex items-center justify-between gap-3 px-3 py-2 border-b border-border/70 bg-muted/20 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-7 h-7 border border-border bg-muted/40 flex items-center justify-center shrink-0">
              <Icon name="menu_book" className="text-white text-sm" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-foreground truncate">
                {t.rsna?.browserTitle || 'rSNA Table & Indicator Browser'}
              </h3>
              <div className="text-[10px] text-muted-foreground font-mono truncate">
                {filtered_tables.length} {t.rsna?.tablesLabel || 'Tables'} · {arg0_props.currentYear}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={on_close}
            className="p-1 border border-border/60 text-muted-foreground hover:text-foreground hover:border-[rgb(200,40,40)] cursor-pointer transition-colors"
            title="Close"
          >
            <Icon name="close" className="text-sm" />
          </button>
        </div>

        {/* Search & Dataset Filter Toolbar */}
        <div className="px-3 py-2 border-b border-border/60 bg-background/50 space-y-2 shrink-0">
          <div className="relative flex items-center">
            <Icon name="search" className="text-xs text-muted-foreground absolute left-2.5 pointer-events-none" />
            <input
              type="text"
              value={search_query}
              onChange={(arg0_e) => {
                set_search_query(arg0_e.target.value)
                set_table_page(1)
                set_indicator_page(1)
              }}
              placeholder={t.rsna?.searchCatalogPlaceholder || 'Search sections, tables, commodities, or indicators...'}
              className="w-full h-8 pl-8 pr-8 bg-card border border-border text-foreground text-xs focus:outline-none focus:border-[rgb(200,40,40)]"
            />
            {search_query && (
              <button
                type="button"
                onClick={() => {
                  set_search_query('')
                  set_table_page(1)
                  set_indicator_page(1)
                }}
                className="absolute right-2 text-muted-foreground hover:text-foreground cursor-pointer"
              >
                <Icon name="close" className="text-xs" />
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
                    set_table_page(1)
                    set_indicator_page(1)
                  }}
                  className={`px-2 py-0.5 text-[10px] border cursor-pointer shrink-0 transition-colors ${is_active
                    ? 'border-[rgb(200,40,40)] bg-[rgb(200,40,40)]/20 text-white font-bold'
                    : 'border-border/60 text-muted-foreground hover:text-foreground bg-card/40'
                    }`}
                >
                  {arg0_tab.label}
                </button>
              )
            })}
          </div>
        </div>

        {/* 3-Pane Paginated Browser */}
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
                  set_table_page(1)
                  set_indicator_page(1)
                }}
                className={`w-full flex items-center justify-between px-2 py-1.5 text-left text-[11px] cursor-pointer transition-colors ${active_section === 'ALL'
                  ? 'bg-[rgb(200,40,40)]/20 border-l-2 border-[rgb(200,40,40)] text-white font-bold'
                  : 'text-foreground hover:bg-muted/40'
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
                      set_table_page(1)
                      set_indicator_page(1)
                    }}
                    className={`w-full flex items-center justify-between gap-1.5 px-2 py-1.5 text-left text-[11px] cursor-pointer transition-colors ${is_sec_active
                      ? 'bg-[rgb(200,40,40)]/20 border-l-2 border-[rgb(200,40,40)] text-white font-bold'
                      : 'text-foreground hover:bg-muted/40'
                      }`}
                  >
                    <span className="truncate" title={arg0_sec.name}>{arg0_sec.name}</span>
                    <span className="font-mono text-[10px] text-muted-foreground shrink-0">{sec_count}</span>
                  </button>
                )
              })}
            </div>
          </div>

          {/* Pane 2: Paginated Tables (8 / page) */}
          <div className="col-span-4 flex flex-col min-h-0 bg-background/20">
            <div className="px-2.5 py-1.5 border-b border-border/50 flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-muted-foreground shrink-0">
              <span>{t.rsna?.tablesLabel || 'Tables'}</span>
              <span className="font-mono">{filtered_tables.length}</span>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar divide-y divide-border/40">
              {paged_tables.length === 0 ? (
                <div className="p-4 text-center text-xs text-muted-foreground">
                  {t.rsna?.noTablesFound || 'No matching econometric tables or indicators.'}
                </div>
              ) : (
                paged_tables.map((arg0_tbl) => {
                  let is_selected = active_table?.id === arg0_tbl.id
                  let is_mapped_tbl = config.bucket === arg0_tbl.id
                  let badges = formatSourceTags(arg0_tbl.sources)
                  let yr_dom = Array.isArray(arg0_tbl.year_domain) ? `${arg0_tbl.year_domain[0]}-${arg0_tbl.year_domain[1]}` : ''
                  return (
                    <button
                      key={arg0_tbl.id}
                      type="button"
                      onClick={() => {
                        set_selected_table_id(arg0_tbl.id)
                        set_indicator_page(1)
                      }}
                      className={`w-full px-2.5 py-2 text-left cursor-pointer transition-colors ${is_selected
                        ? 'bg-muted/60 border-l-2 border-[rgb(200,40,40)]'
                        : is_mapped_tbl
                          ? 'bg-[rgb(60,150,60)]/10 hover:bg-muted/40'
                          : 'hover:bg-muted/30'
                        }`}
                    >
                      <div className="flex items-start justify-between gap-1.5">
                        <span className="text-[11px] font-semibold text-foreground leading-snug line-clamp-2" title={arg0_tbl.name}>
                          {arg0_tbl.name}
                        </span>
                        {is_mapped_tbl && (
                          <span className="w-2 h-2 rounded-full bg-[rgb(60,150,60)] shrink-0 mt-1" title="Mapped" />
                        )}
                      </div>
                      <div className="mt-1 flex items-center justify-between gap-1 text-[9px] text-muted-foreground font-mono">
                        <span className="truncate">{badges.join(' / ')} {yr_dom ? `· ${yr_dom}` : ''}</span>
                        <span className="shrink-0">{arg0_tbl.indicators?.length || 0} ind · {arg0_tbl.territory_count || 0} masks</span>
                      </div>
                    </button>
                  )
                })
              )}
            </div>

            {/* Table Pagination Bar */}
            <div className="px-2 py-1.5 border-t border-border/50 bg-muted/20 flex items-center justify-between text-[10px] shrink-0">
              <button
                type="button"
                disabled={safe_table_page <= 1}
                onClick={() => set_table_page(Math.max(1, safe_table_page - 1))}
                className="px-1.5 py-0.5 border border-border/60 bg-card/60 disabled:opacity-40 hover:border-[rgb(200,40,40)] cursor-pointer disabled:cursor-default"
              >
                {t.rsna?.prevPage || 'Prev'}
              </button>
              <span className="font-mono text-muted-foreground">
                {formatLocalisedString(t.rsna?.pageOf || 'Page £1£ / £2£', safe_table_page, total_table_pages)}
              </span>
              <button
                type="button"
                disabled={safe_table_page >= total_table_pages}
                onClick={() => set_table_page(Math.min(total_table_pages, safe_table_page + 1))}
                className="px-1.5 py-0.5 border border-border/60 bg-card/60 disabled:opacity-40 hover:border-[rgb(200,40,40)] cursor-pointer disabled:cursor-default"
              >
                {t.rsna?.nextPage || 'Next'}
              </button>
            </div>
          </div>

          {/* Pane 3: Paginated Indicators (10 / page) */}
          <div className="col-span-5 flex flex-col min-h-0 bg-background/10">
            <div className="px-2.5 py-1.5 border-b border-border/50 flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-muted-foreground shrink-0">
              <span className="truncate">{active_table ? active_table.name : (t.rsna?.indicatorsLabel || 'Indicators')}</span>
              <span className="font-mono shrink-0">{filtered_indicators.length}</span>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar divide-y divide-border/40">
              {paged_indicators.length === 0 ? (
                <div className="p-4 text-center text-xs text-muted-foreground">
                  {t.rsna?.noTablesFound || 'No matching econometric tables or indicators.'}
                </div>
              ) : (
                paged_indicators.map((arg0_ind) => {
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
                        on_select_indicator(active_table.id, arg0_ind.id)
                        on_close()
                      }}
                      className={`w-full px-2.5 py-1.5 flex items-center justify-between gap-2 text-left cursor-pointer transition-colors ${is_mapped_ind
                        ? 'bg-[rgb(60,150,60)]/15 border-l-2 border-[rgb(60,150,60)]'
                        : 'hover:bg-muted/35'
                        }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="text-[11px] font-medium text-foreground truncate" title={arg0_ind.name}>
                          {arg0_ind.name}
                        </div>
                        <div className="text-[9px] text-muted-foreground font-mono truncate">
                          {arg0_ind.unit || 'units'} · {arg0_ind.territory_count || 0} masks {yr_dom ? `· ${yr_dom}` : ''} {src_tags.length > 0 ? `· ${src_tags.join('+')}` : ''}
                        </div>
                      </div>
                      <span
                        className={`px-1.5 py-0.5 text-[9px] border shrink-0 ${is_mapped_ind
                          ? 'border-[rgb(60,150,60)] bg-[rgb(60,150,60)]/20 text-[rgb(60,150,60)] font-bold'
                          : 'border-border/60 text-muted-foreground hover:border-[rgb(200,40,40)] hover:text-white'
                          }`}
                      >
                        {is_mapped_ind ? 'Active' : (t.rsna?.showOnMap || 'Show on map')}
                      </span>
                    </button>
                  )
                })
              )}
            </div>

            {/* Indicator Pagination Bar */}
            <div className="px-2 py-1.5 border-t border-border/50 bg-muted/20 flex items-center justify-between text-[10px] shrink-0">
              <button
                type="button"
                disabled={safe_ind_page <= 1}
                onClick={() => set_indicator_page(Math.max(1, safe_ind_page - 1))}
                className="px-1.5 py-0.5 border border-border/60 bg-card/60 disabled:opacity-40 hover:border-[rgb(200,40,40)] cursor-pointer disabled:cursor-default"
              >
                {t.rsna?.prevPage || 'Prev'}
              </button>
              <span className="font-mono text-muted-foreground">
                {formatLocalisedString(t.rsna?.pageOf || 'Page £1£ / £2£', safe_ind_page, total_ind_pages)}
              </span>
              <button
                type="button"
                disabled={safe_ind_page >= total_ind_pages}
                onClick={() => set_indicator_page(Math.min(total_ind_pages, safe_ind_page + 1))}
                className="px-1.5 py-0.5 border border-border/60 bg-card/60 disabled:opacity-40 hover:border-[rgb(200,40,40)] cursor-pointer disabled:cursor-default"
              >
                {t.rsna?.nextPage || 'Next'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

export default RsnaCatalogBrowser
