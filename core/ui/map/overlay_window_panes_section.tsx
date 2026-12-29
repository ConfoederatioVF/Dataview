/**
 * Per-window Overlay Compositor pane management section rendered inside the right-click
 * Appearance window. Allows adding, removing, rearranging, and splitting panes as well as
 * choosing column count strictly for the selected compositor window without affecting sibling windows.
 *
 * @module core/ui/map/overlay_window_panes_section
 */

import React from 'react'
import type {
  OverlayCompositorWindow,
  OverlayGraphChartId,
} from '@framework/geopng/types.ts'
import { Icon } from '@ui/components/icon'
import { ALL_OVERLAY_GRAPH_CHART_IDS } from './overlay_graph_layout.ts'
import { useLocalisation } from '@localisation'

export interface OverlayWindowPanesSectionProps {
  onCloseWindow: (arg0_win_id: string) => void
  onCreateWindow: (arg0_chart_id?: OverlayGraphChartId) => void
  onMergeIntoWindow: (arg0_src_id: string, arg1_dst_id: string) => void
  onSelectWindow: (arg0_win_id: string) => void
  onSplitPane: (arg0_win_id: string, arg1_chart_id: OverlayGraphChartId) => void
  onUpdateWindow: (arg0_win_id: string, arg1_patch: Partial<OverlayCompositorWindow>) => void
  targetWindowId: string
  windows: OverlayCompositorWindow[]
}

let ACTIVE_BTN_CLASS = 'bg-primary text-primary-foreground border-primary font-bold'
let INACTIVE_BTN_CLASS = 'bg-background hover:bg-muted text-muted-foreground hover:text-foreground border-border'


/**
 * Builds localised icon and label metadata for all 8 Overlay Graph chart types.
 *
 * @param {any} arg0_og_t
 *
 * @returns {Record<OverlayGraphChartId, { icon: string; label: string }>}
 */
export function getOverlayChartMetaMap (arg0_og_t: any): Record<OverlayGraphChartId, { icon: string; label: string }> {
  //Convert from parameters
  let og_t = arg0_og_t || {}

  //Return statement
  return {
    area: { icon: 'public', label: og_t.chartTileArea || 'Area (Polities)' },
    cities: { icon: 'location_city', label: og_t.chartTileCities || 'Settlements' },
    economy: { icon: 'trending_up', label: og_t.chartTileEconomy || 'Economies' },
    events: { icon: 'history_edu', label: og_t.chartTileEvents || 'Event Box' },
    gini: { icon: 'bar_chart', label: og_t.chartTileGini || 'Gini' },
    population: { icon: 'groups', label: og_t.chartTilePopulation || 'Population' },
    pyramids: { icon: 'stacked_bar_chart', label: og_t.chartTilePyramids || 'Pyramids + World' },
    sectors: { icon: 'donut_small', label: og_t.chartTileSectors || 'Sectors' },
  }
}


/**
 * Per-window panes & column manager scoped strictly to `targetWindowId`.
 *
 * @param {OverlayWindowPanesSectionProps} arg0_props
 *
 * @returns {React.ReactElement | null}
 */
export function OverlayWindowPanesSection (arg0_props: OverlayWindowPanesSectionProps): React.ReactElement | null {
  //Convert from parameters
  let on_close_window = arg0_props.onCloseWindow
  let on_create_window = arg0_props.onCreateWindow
  let on_merge_into = arg0_props.onMergeIntoWindow
  let on_select_window = arg0_props.onSelectWindow
  let on_split_pane = arg0_props.onSplitPane
  let on_update_window = arg0_props.onUpdateWindow
  let target_window_id = arg0_props.targetWindowId
  let windows = arg0_props.windows

  //Declare local instance variables
  let { t } = useLocalisation()
  let og_t = t.overlayGraph!
  let chart_meta = getOverlayChartMetaMap(og_t)
  let target_idx = windows.findIndex((arg0_w) => arg0_w.id === target_window_id)
  let active_idx = target_idx >= 0 ? target_idx : 0
  let active_win = windows[active_idx] || null

  //Guard clauses: when all windows are closed, let the user spawn a new window directly with any chart
  if (!active_win) {
    return (
      <div className="space-y-2" data-overlay-window-panes-section="empty">
        <div className="flex items-center justify-between gap-1">
          <span className="text-muted-foreground text-xs">{og_t.activeCharts || 'Active Charts'}</span>
          <button
            type="button"
            data-overlay-new-window-btn="true"
            onClick={() => on_create_window()}
            className="h-[var(--ui-control-height-sm)] px-2 inline-flex items-center gap-1 text-xs border border-border bg-background hover:bg-muted text-foreground rounded-none cursor-pointer transition-colors"
            title={og_t.newWindow || 'New Window'}
          >
            <Icon name="add_box" size={13} className="text-primary" />
            <span>{og_t.newWindow || 'New Window'}</span>
          </button>
        </div>
        <div className="grid grid-cols-2 gap-1">
          {ALL_OVERLAY_GRAPH_CHART_IDS.map((arg0_cid) => {
            let meta = chart_meta[arg0_cid]
            return (
              <button
                key={arg0_cid}
                type="button"
                data-overlay-win-toggle-chart={arg0_cid}
                data-flat-control="true"
                onClick={() => on_create_window(arg0_cid)}
                className={`h-[var(--ui-control-height-sm)] px-1.5 inline-flex items-center gap-1 text-xs border rounded-none cursor-pointer transition-colors min-w-0 ${INACTIVE_BTN_CLASS}`}
              >
                <Icon name={meta.icon} size={13} className="shrink-0" />
                <span className="truncate">{meta.label}</span>
              </button>
            )
          })}
        </div>
      </div>
    )
  }

  let win_charts = active_win.charts
  let win_chart_set = new Set<OverlayGraphChartId>(win_charts)
  let sibling_windows = windows
    .map((arg0_w, arg1_i) => ({ idx: arg1_i, win: arg0_w }))
    .filter((arg0_x) => arg0_x.win.id !== active_win.id)

  //Function body
  let handleTogglePaneInWindow = (arg0_cid: OverlayGraphChartId) => {
    if (win_chart_set.has(arg0_cid)) {
      if (win_charts.length <= 1) {
        on_close_window(active_win.id)
        return
      }
      on_update_window(active_win.id, {
        charts: win_charts.filter((arg0_c) => arg0_c !== arg0_cid),
      })
    } else {
      on_update_window(active_win.id, {
        charts: [...win_charts, arg0_cid],
      })
    }
  }

  let handleMovePane = (arg0_idx: number, arg1_delta: -1 | 1) => {
    let next_idx = arg0_idx + arg1_delta
    if (next_idx < 0 || next_idx >= win_charts.length)
      return
    let copy = [...win_charts]
    let tmp = copy[arg0_idx]
    copy[arg0_idx] = copy[next_idx]
    copy[next_idx] = tmp
    on_update_window(active_win.id, { charts: copy })
  }

  let col_options: Array<{ label: string; value: number | undefined }> = [
    { label: og_t.columnsAuto || 'Auto', value: undefined },
    { label: '1', value: 1 },
    { label: '2', value: 2 },
    { label: '3', value: 3 },
    { label: '4', value: 4 },
  ]

  //Return statement
  return (
    <div className="space-y-2.5" data-overlay-window-panes-section={active_win.id}>
      {/* Window Selector Tabs + New Window */}
      <div className="flex items-center gap-1 flex-wrap">
        {windows.map((arg0_w, arg1_i) => {
          let is_sel = arg0_w.id === active_win.id
          let lbl = og_t.windowLabel ? og_t.windowLabel.replace('£1£', String(arg1_i + 1)) : `Window ${arg1_i + 1}`
          return (
            <button
              key={arg0_w.id}
              type="button"
              data-overlay-window-tab={arg0_w.id}
              data-flat-control={is_sel ? undefined : 'true'}
              onClick={() => on_select_window(arg0_w.id)}
              className={`h-[var(--ui-control-height-sm)] px-2 inline-flex items-center gap-1 text-xs border rounded-none cursor-pointer transition-colors ${
                is_sel ? ACTIVE_BTN_CLASS : INACTIVE_BTN_CLASS
              }`}
            >
              <span>{lbl}</span>
              <span className="opacity-75 tabular-nums">({arg0_w.charts.length})</span>
            </button>
          )
        })}
        <button
          type="button"
          data-overlay-new-window-btn="true"
          onClick={() => on_create_window()}
          className="h-[var(--ui-control-height-sm)] px-2 inline-flex items-center gap-1 text-xs border border-border bg-background hover:bg-muted text-foreground rounded-none cursor-pointer transition-colors"
          title={og_t.newWindow || 'New Window'}
        >
          <Icon name="add_box" size={13} className="text-primary" />
          <span>{og_t.newWindow || 'New Window'}</span>
        </button>
      </div>

      {/* Add / Remove Panes Strictly Within This Window */}
      <div className="space-y-1">
        <span className="text-muted-foreground block">
          {og_t.windowPanesToggle || 'Panes in This Window'}
        </span>
        <div className="grid grid-cols-2 gap-1" data-overlay-window-pane-toggles={active_win.id}>
          {ALL_OVERLAY_GRAPH_CHART_IDS.map((arg0_cid) => {
            let meta = chart_meta[arg0_cid]
            let is_on = win_chart_set.has(arg0_cid)
            return (
              <button
                key={arg0_cid}
                type="button"
                data-overlay-win-toggle-chart={arg0_cid}
                data-flat-control={is_on ? undefined : 'true'}
                onClick={() => handleTogglePaneInWindow(arg0_cid)}
                className={`h-[var(--ui-control-height-sm)] px-1.5 inline-flex items-center gap-1 text-xs border rounded-none cursor-pointer transition-colors min-w-0 ${
                  is_on ? ACTIVE_BTN_CLASS : INACTIVE_BTN_CLASS
                }`}
              >
                <Icon name={meta.icon} size={13} className="shrink-0" />
                <span className="truncate">{meta.label}</span>
              </button>
            )
          })}
        </div>
      </div>

      {/* Rearrange Order & Split Panes in This Window */}
      <div className="space-y-1">
        <span className="text-muted-foreground block">
          {og_t.paneOrderAndSplit || 'Pane Order & Split'}
        </span>
        <div className="space-y-1">
          {win_charts.map((arg0_cid, arg1_i) => {
            let meta = chart_meta[arg0_cid]
            return (
              <div
                key={`${active_win.id}_${arg0_cid}`}
                data-overlay-win-pane-row={arg0_cid}
                className="flex items-center justify-between gap-1 px-1.5 py-1 border border-border bg-background/60"
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="text-[11px] text-muted-foreground tabular-nums w-3 shrink-0">{arg1_i + 1}.</span>
                  <Icon name={meta.icon} size={13} className="text-primary shrink-0" />
                  <span className="text-xs font-medium text-foreground truncate">{meta.label}</span>
                </div>
                <div className="flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    disabled={arg1_i === 0}
                    onClick={() => handleMovePane(arg1_i, -1)}
                    title={og_t.movePaneUp || 'Move up'}
                    className="w-[var(--ui-control-height-sm)] h-[var(--ui-control-height-sm)] inline-flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted disabled:opacity-30 cursor-pointer"
                  >
                    <Icon name="arrow_upward" size={13} />
                  </button>
                  <button
                    type="button"
                    disabled={arg1_i === win_charts.length - 1}
                    onClick={() => handleMovePane(arg1_i, 1)}
                    title={og_t.movePaneDown || 'Move down'}
                    className="w-[var(--ui-control-height-sm)] h-[var(--ui-control-height-sm)] inline-flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted disabled:opacity-30 cursor-pointer"
                  >
                    <Icon name="arrow_downward" size={13} />
                  </button>
                  {win_charts.length > 1 && (
                    <button
                      type="button"
                      data-overlay-split-pane-btn={arg0_cid}
                      onClick={() => on_split_pane(active_win.id, arg0_cid)}
                      title={og_t.splitIntoNewWindow || 'Split into New Window'}
                      className="w-[var(--ui-control-height-sm)] h-[var(--ui-control-height-sm)] inline-flex items-center justify-center text-muted-foreground hover:text-primary hover:bg-muted cursor-pointer"
                    >
                      <Icon name="open_in_new" size={13} />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleTogglePaneInWindow(arg0_cid)}
                    title={og_t.removePane || 'Remove pane'}
                    className="w-[var(--ui-control-height-sm)] h-[var(--ui-control-height-sm)] inline-flex items-center justify-center text-muted-foreground hover:text-red-400 hover:bg-muted cursor-pointer"
                  >
                    <Icon name="close" size={13} />
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      </div>

      {/* Per-Window Columns Selector (strictly isolated to this window) */}
      <div className="space-y-1">
        <span className="text-muted-foreground block">
          {og_t.windowColumns || 'Columns (This Window)'}
        </span>
        <div className="grid grid-cols-5 gap-1">
          {col_options.map((arg0_opt) => {
            let is_sel = active_win.columns === arg0_opt.value
            return (
              <button
                key={arg0_opt.label}
                type="button"
                data-flat-control={is_sel ? undefined : 'true'}
                onClick={() => on_update_window(active_win.id, { columns: arg0_opt.value })}
                className={`h-[var(--ui-control-height-sm)] px-1 text-xs border rounded-none cursor-pointer transition-colors ${
                  is_sel ? ACTIVE_BTN_CLASS : INACTIVE_BTN_CLASS
                }`}
              >
                {arg0_opt.label}
              </button>
            )
          })}
        </div>
      </div>

      {/* Merge / Close Window Actions (always allow closing active window, including the last one) */}
      <div className="flex items-center justify-between gap-1.5 pt-1.5 border-t border-border/60 flex-wrap">
        {sibling_windows.map((arg0_sib) => {
          let lbl = og_t.windowLabel ? og_t.windowLabel.replace('£1£', String(arg0_sib.idx + 1)) : `Window ${arg0_sib.idx + 1}`
          return (
            <button
              key={arg0_sib.win.id}
              type="button"
              onClick={() => on_merge_into(active_win.id, arg0_sib.win.id)}
              className="h-[var(--ui-control-height-sm)] px-2 inline-flex items-center gap-1 text-xs border border-border bg-background hover:bg-muted text-foreground rounded-none cursor-pointer transition-colors"
            >
              <Icon name="merge" size={13} className="text-primary" />
              <span>{og_t.mergeIntoWindow ? og_t.mergeIntoWindow.replace('£1£', lbl) : `Merge into ${lbl}`}</span>
            </button>
          )
        })}
        <button
          type="button"
          data-overlay-panes-close-window={active_win.id}
          onClick={() => on_close_window(active_win.id)}
          className="h-[var(--ui-control-height-sm)] px-2 inline-flex items-center gap-1 text-xs border border-red-500/50 bg-red-500/10 hover:bg-red-500/20 text-red-400 rounded-none cursor-pointer transition-colors"
        >
          <Icon name="delete_outline" size={13} />
          <span>{og_t.closeWindow || 'Close Window'}</span>
        </button>
      </div>
    </div>
  )
}
