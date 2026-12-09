import React, { useMemo } from 'react'
import { RsnaConfig } from '@ui/map/use_rsna_layer'
import { Icon } from '@ui/components/icon'
import { Slider } from '@ui/components/slider'
import { formatLocalisedString, useLocalisation } from '@localisation'

export interface RsnaSettingsProps {
  catalog: any | null
  config: RsnaConfig
  isBrowserOpen?: boolean
  onChangeConfig: React.Dispatch<React.SetStateAction<RsnaConfig>>
  onToggleBrowser?: () => void
  sliceCount?: number
  sliceUnit?: string
}

/**
 * Compact control suite inside MapmodesTray for rSNA, launching the paginated Catalog Browser instead of giant dropdowns.
 *
 * @param {RsnaSettingsProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let RsnaSettings: React.FC<RsnaSettingsProps> = function (arg0_props) {
  //Convert from parameters
  let props = arg0_props
  let catalog = props.catalog
  let config = props.config
  let is_browser_open = Boolean(props.isBrowserOpen)
  let on_change = props.onChangeConfig
  let on_toggle_browser = props.onToggleBrowser
  let { t } = useLocalisation()

  let active_bucket_obj = useMemo(() => {
    if (!catalog?.groups)
      return null
    let group_entries = Object.values(catalog.groups) as any[][]
    for (let i = 0; i < group_entries.length; i++) {
      let arr = group_entries[i]
      if (!Array.isArray(arr))
        continue
      let found = arr.find((arg0_b: any) => arg0_b.id === config.bucket)
      if (found)
        return found
    }
    return null
  }, [catalog, config.bucket])

  let active_ind_obj = useMemo(() => {
    let inds: any[] = active_bucket_obj?.indicators || []
    return inds.find((arg0_i: any) => arg0_i.id === config.indicator) || null
  }, [active_bucket_obj, config.indicator])

  let src_options: { id: RsnaConfig['source']; label: string }[] = [
    { id: 'all', label: t.rsna?.allShort || 'All' },
    { id: 'harmonised', label: t.rsna?.harmonised || 'Harmonised' },
    { id: 'br_mitchell', label: 'BRM' },
    { id: 'wid', label: 'WID' },
    { id: 'global_collaboratory', label: 'GC' },
  ]

  let gran_options: { id: RsnaConfig['granularity']; label: string }[] = [
    { id: 'active', label: t.rsna?.activeMasks || 'Active' },
    { id: 'country', label: t.rsna?.countries || 'Polities' },
    { id: 'subadmin', label: t.rsna?.subadmin || 'Subadmin' },
    { id: 'city', label: t.rsna?.cities || 'Cities' },
  ]

  let bucket_label = active_bucket_obj?.name || catalog?.bucket_meta?.[config.bucket]?.name || config.bucket
  let section_label = active_bucket_obj?.section_name || catalog?.bucket_meta?.[config.bucket]?.section_name || ''
  let indicator_label = active_ind_obj?.name || catalog?.indicator_meta?.[config.bucket]?.[config.indicator]?.name || config.indicator
  let unit_label = props.sliceUnit || active_ind_obj?.unit || catalog?.indicator_meta?.[config.bucket]?.[config.indicator]?.unit || ''

  //Return statement
  return (
    <div className="mt-1 ml-3 p-2 border border-border/60 bg-background/70 space-y-2 text-[11px] font-sans">
      {/* Active Table & Indicator Summary Card */}
      <div className="p-2 border border-border/70 bg-card/85 space-y-1">
        <div className="flex items-center justify-between gap-1 text-[9px] text-muted-foreground uppercase tracking-wider">
          <span className="truncate">{section_label || (t.rsna?.section || 'Section')}</span>
          <span className="font-mono text-[9px] text-foreground shrink-0">
            {props.sliceCount ?? 0} {t.rsna?.countries || 'Masks'}
          </span>
        </div>
        <div className="text-[11px] font-bold text-foreground truncate" title={bucket_label}>
          {bucket_label}
        </div>
        <div className="flex items-center justify-between gap-1.5 pt-0.5 border-t border-border/40">
          <span className="text-[11px] text-white font-medium truncate" title={indicator_label}>
            {indicator_label}
          </span>
          {unit_label && (
            <span className="text-[9px] font-mono text-muted-foreground shrink-0">{unit_label}</span>
          )}
        </div>
      </div>

      {/* Paginated Catalog Browser Launcher */}
      {on_toggle_browser && (
        <button
          type="button"
          onClick={on_toggle_browser}
          className={`w-full flex items-center justify-between px-2 py-1.5 border text-[11px] font-bold cursor-pointer transition-colors ${is_browser_open
            ? 'border-[rgb(200,40,40)] bg-[rgb(200,40,40)]/20 text-white'
            : 'border-border bg-card hover:border-[rgb(200,40,40)] text-foreground'
            }`}
        >
          <span className="flex items-center gap-1.5 truncate">
            <Icon name="menu_book" className="text-xs shrink-0" />
            <span className="truncate">{t.rsna?.browseTables || 'Browse Tables & Indicators'}</span>
          </span>
          <Icon name={is_browser_open ? 'close' : 'open_in_new'} className="text-xs shrink-0" />
        </button>
      )}

      {/* Dataset / Masks Selector */}
      <div className="space-y-1">
        <span className="text-muted-foreground block text-[10px]">{t.rsna?.source || 'Dataset / Masks'}</span>
        <div className="flex items-stretch gap-0.5 border border-border/60 p-0.5 bg-card/40">
          {src_options.map((arg0_opt) => (
            <button
              key={arg0_opt.id}
              type="button"
              onClick={() => on_change((arg0_prev) => ({ ...arg0_prev, source: arg0_opt.id }))}
              className={`flex-1 py-0.5 px-1 text-[10px] whitespace-nowrap cursor-pointer transition-colors ${config.source === arg0_opt.id
                ? 'bg-[rgb(200,40,40)] text-white font-bold'
                : 'text-muted-foreground hover:text-foreground'
                }`}
            >
              {arg0_opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Mask Scope Selector */}
      <div className="space-y-1">
        <span className="text-muted-foreground block text-[10px]">{t.rsna?.granularity || 'Mask Scope'}</span>
        <div className="grid grid-cols-4 gap-0.5 border border-border/60 p-0.5 bg-card/40">
          {gran_options.map((arg0_opt) => (
            <button
              key={arg0_opt.id}
              type="button"
              onClick={() => on_change((arg0_prev) => ({ ...arg0_prev, granularity: arg0_opt.id }))}
              className={`py-0.5 px-1 text-[10px] truncate cursor-pointer transition-colors ${config.granularity === arg0_opt.id
                ? 'bg-[rgb(200,40,40)] text-white font-bold'
                : 'text-muted-foreground hover:text-foreground'
                }`}
            >
              {arg0_opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Temporal Match Window */}
      <div className="space-y-1">
        <div className="flex justify-between text-muted-foreground text-[10px]">
          <span>{formatLocalisedString(t.rsna?.temporalWindow || 'Match Window (±£1£ yrs)', config.windowYears)}</span>
          <span className="font-mono text-foreground">±{config.windowYears} yr</span>
        </div>
        <Slider
          value={[config.windowYears]}
          min={0}
          max={10}
          step={1}
          onValueChange={([arg0_v]) => on_change((arg0_prev) => ({ ...arg0_prev, windowYears: arg0_v }))}
        />
      </div>
    </div>
  )
}

export default RsnaSettings
