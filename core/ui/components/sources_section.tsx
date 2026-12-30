import React, { useState } from 'react'
import { Icon } from '@ui/components/icon'
import { MarkdownRenderer } from '@ui/components/markdown_renderer'
import { useLocalisation } from '@localisation'
import {
  readLocalStorageItem,
  writeLocalStorageItem,
} from '@framework/utils/user_settings_storage.ts'

export interface SourcesSectionProps {
  className?: string
  label?: string
  maxHeightClass?: string
  sourceIds?: string
  sources: string[]
}

let global_is_sources_collapsed = false

/**
 * Returns whether citation source sections are collapsed globally across details panels.
 *
 * @returns {boolean}
 */
function isSourcesCollapsed (): boolean {
  let stored = readLocalStorageItem('dataview_sources_collapsed')
  if (stored !== null)
    return stored === 'true'

  //Return statement
  return global_is_sources_collapsed
}


/**
 * Resets the in-memory collapsed default for citation source sections across details panels.
 *
 * @returns {void}
 */
export function resetSourcesCollapsedDefault (): void {
  global_is_sources_collapsed = false
}


/**
 * Synchronises the in-memory collapsed flag for citation source sections from `localStorage`.
 *
 * @returns {void}
 */
export function syncSourcesCollapsedFromStorage (): void {
  let stored = readLocalStorageItem('dataview_sources_collapsed')
  global_is_sources_collapsed = stored === 'true'
}


/**
 * Persists whether citation source sections are collapsed globally across details panels.
 *
 * @param {boolean} arg0_collapsed
 *
 * @returns {void}
 */
function setSourcesCollapsed (arg0_collapsed: boolean): void {
  //Convert from parameters
  let collapsed = arg0_collapsed

  //Function body
  global_is_sources_collapsed = collapsed
  writeLocalStorageItem('dataview_sources_collapsed', String(collapsed))
}


/**
 * Renders a collapsible MLA-9 Markdown sources panel with a chevron toggle matching `Information`
 * and a numbered `<ol>` list of citations.
 *
 * @param {SourcesSectionProps} arg0_props
 *
 * @returns {React.ReactElement | null}
 */
export function SourcesSection (arg0_props: SourcesSectionProps): React.ReactElement | null {
  //Convert from parameters
  let class_name = arg0_props.className
  let label = arg0_props.label
  let max_height_class = arg0_props.maxHeightClass || 'max-h-48'
  let source_ids = arg0_props.sourceIds ?? ''
  let sources = arg0_props.sources

  //Declare local instance variables
  let [is_collapsed, set_is_collapsed] = useState<boolean>(isSourcesCollapsed)
  let { t } = useLocalisation()

  //Guard clauses
  if (!sources || sources.length === 0)
    return null

  //Function body
  let collapse_title = t.mapPanels.cityDetails.collapseSources || t.mapPanels.historicalBorders.collapseSources || 'Collapse sources'
  let expand_title = t.mapPanels.cityDetails.expandSources || t.mapPanels.historicalBorders.expandSources || 'Expand sources'
  let handle_toggle = () => {
    let next_collapsed = !is_collapsed
    set_is_collapsed(next_collapsed)
    setSourcesCollapsed(next_collapsed)
  }
  let resolved_label = label || t.mapPanels.cityDetails.sources || t.mapPanels.historicalBorders.sources || 'Sources'

  let inner_content = (
    <div className="border border-border bg-card/50">
      <button
        type="button"
        aria-expanded={!is_collapsed}
        onClick={handle_toggle}
        className="w-full flex items-center justify-between text-xs font-semibold text-foreground py-2 px-2.5 bg-muted/40 hover:bg-muted/70 cursor-pointer select-none transition-colors group"
        title={is_collapsed ? expand_title : collapse_title}
      >
        <div className="flex items-center gap-2 min-w-0">
          <Icon name="menu_book" className="text-sm text-foreground shrink-0" />
          <span className="uppercase tracking-wider font-mono text-[11px] truncate">
            {resolved_label} ({sources.length})
          </span>
        </div>
        <div className="flex items-center gap-1 text-muted-foreground group-hover:text-foreground shrink-0">
          <Icon
            name={is_collapsed ? 'expand_more' : 'expand_less'}
            className="text-base transition-transform"
          />
        </div>
      </button>

      {!is_collapsed && (
        <div className="p-2.5 bg-card border-t border-border animate-in fade-in-0 duration-150">
          <ol
            style={{ listStyleType: 'decimal' }}
            className={`list-decimal list-outside pl-6 space-y-1.5 text-[11px] text-muted-foreground font-sans bg-card ${max_height_class} overflow-y-auto custom-scrollbar`}
            data-source-ids={source_ids}
          >
            {sources.map((arg0_src, arg1_i) => (
              <li key={arg1_i} className="break-words leading-relaxed select-text pl-0.5 marker:text-muted-foreground">
                <MarkdownRenderer inline content={arg0_src} />
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  )

  //Return statement
  return class_name ? (
    <div className={class_name}>
      {inner_content}
    </div>
  ) : inner_content
}
