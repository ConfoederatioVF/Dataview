/**
 * WYSIWYG Mapmode Access configuration section inside the Administration Panel's
 * Role Management editor (`AdminRolesPanel`).
 *
 * Groups all live Dataview mapmodes by dataset category in collapsible accordions
 * matching the standard Dataview accordion style, with search filtering, per-category
 * enable/clear controls, and an unrestricted `All mapmodes (*)` mode.
 *
 * @module core/ui/admin/admin_role_mapmodes_section
 */

import React, { useMemo, useState } from 'react'
import type { AdminMapmodeEntry } from '@framework/auth/admin_client'
import { useLocalisation } from '@localisation'
import { Icon } from '@ui/components/icon'
import { Input } from '@ui/components/input'

export interface AdminRoleMapmodesSectionProps {
  allowedLayers: string[]
  isReadOnly: boolean
  mapmodeCatalogue: AdminMapmodeEntry[]
  onChangeAllowedLayers: (arg0_next_layers: string[]) => void
}


/**
 * Renders the searchable, category-grouped WYSIWYG mapmode access matrix for a role.
 *
 * @param {AdminRoleMapmodesSectionProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let AdminRoleMapmodesSection: React.FC<AdminRoleMapmodesSectionProps> = function (arg0_props) {
  //Convert from parameters
  let allowed_layers = arg0_props.allowedLayers
  let is_read_only = arg0_props.isReadOnly
  let mapmode_catalogue = arg0_props.mapmodeCatalogue
  let on_change_allowed_layers = arg0_props.onChangeAllowedLayers

  //Declare local instance variables
  let { formatString, t } = useLocalisation()
  let acc = t.account!
  let adm = t.admin!
  let [expanded_categories, set_expanded_categories] = useState<Record<string, boolean>>({})
  let [search_query, set_search_query] = useState<string>('')

  let all_ids = useMemo(
    () => mapmode_catalogue.map((arg0_m) => arg0_m.id),
    [mapmode_catalogue]
  )
  let has_all_layers = allowed_layers.includes('*')
  let allowed_set = useMemo(() => new Set<string>(allowed_layers), [allowed_layers])
  let enabled_total_count = useMemo(() => {
    if (has_all_layers)
      return mapmode_catalogue.length
    let cnt = 0
    for (let i = 0; i < mapmode_catalogue.length; i++) {
      if (allowed_set.has(mapmode_catalogue[i].id))
        cnt++
    }
    return cnt
  }, [allowed_set, has_all_layers, mapmode_catalogue])

  let trimmed_search = search_query.trim().toLowerCase()
  let is_searching = trimmed_search.length > 0

  let grouped_categories = useMemo(() => {
    let map = new Map<string, AdminMapmodeEntry[]>()
    for (let i = 0; i < mapmode_catalogue.length; i++) {
      let entry = mapmode_catalogue[i]
      if (is_searching) {
        let haystack = `${entry.name} ${entry.short_name || ''} ${entry.id} ${entry.category}`.toLowerCase()
        if (!haystack.includes(trimmed_search))
          continue
      }
      let existing = map.get(entry.category)
      if (existing)
        existing.push(entry)
      else
        map.set(entry.category, [entry])
    }
    return Array.from(map.entries()).map(([arg0_category, arg1_entries]) => ({
      category: arg0_category,
      entries: arg1_entries,
    }))
  }, [is_searching, mapmode_catalogue, trimmed_search])

  //Function body
  let commit_layer_set = (arg0_next_set: Set<string>) => {
    if (all_ids.length > 0 && arg0_next_set.size >= all_ids.length) {
      let covers_all = all_ids.every((arg0_id) => arg0_next_set.has(arg0_id))
      if (covers_all) {
        on_change_allowed_layers(['*'])
        return
      }
    }
    let next_list = Array.from(arg0_next_set).sort((arg0_a, arg1_b) =>
      arg0_a.localeCompare(arg1_b, undefined, { sensitivity: 'base' })
    )
    on_change_allowed_layers(next_list)
  }

  let handle_toggle_all = () => {
    if (is_read_only)
      return
    on_change_allowed_layers(has_all_layers ? [] : ['*'])
  }

  let handle_clear_all = () => {
    if (is_read_only)
      return
    on_change_allowed_layers([])
  }

  let handle_toggle_mapmode = (arg0_mapmode_id: string) => {
    if (is_read_only)
      return
    let next_set = new Set<string>(has_all_layers ? all_ids : allowed_layers)
    if (next_set.has(arg0_mapmode_id))
      next_set.delete(arg0_mapmode_id)
    else
      next_set.add(arg0_mapmode_id)
    commit_layer_set(next_set)
  }

  let handle_set_category = (arg0_entries: AdminMapmodeEntry[], arg1_enabled: boolean) => {
    if (is_read_only)
      return
    let next_set = new Set<string>(has_all_layers ? all_ids : allowed_layers)
    for (let i = 0; i < arg0_entries.length; i++) {
      if (arg1_enabled)
        next_set.add(arg0_entries[i].id)
      else
        next_set.delete(arg0_entries[i].id)
    }
    commit_layer_set(next_set)
  }

  let toggle_category_open = (arg0_category: string) => {
    set_expanded_categories((arg0_prev) => ({
      ...arg0_prev,
      [arg0_category]: !arg0_prev[arg0_category],
    }))
  }

  let all_btn_style: React.CSSProperties | undefined = has_all_layers
    ? {
        backgroundColor: 'rgba(60, 150, 60, 0.18)',
        borderColor: 'rgba(60, 150, 60, 0.55)',
        color: 'var(--toggled-on-colour)',
      }
    : undefined

  //Return statement
  return (
    <div id="dataview-admin-role-mapmodes" className="space-y-2 pt-2 border-t border-border">
      {/* Section Header & Wildcard Controls */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-xs font-bold text-foreground uppercase tracking-wider">
            {adm.roleLayerAccessTitle}
          </span>
          <span className="text-xs text-muted-foreground tabular-nums">
            ({formatString(adm.roleMapmodesEnabledCount, enabled_total_count, mapmode_catalogue.length)})
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            id="dataview-admin-role-layer-all"
            type="button"
            role="switch"
            aria-checked={has_all_layers}
            disabled={is_read_only}
            data-admin-mapmode-all="true"
            data-keep-border="true"
            onClick={handle_toggle_all}
            style={all_btn_style}
            className={`h-[var(--ui-control-height-sm)] px-2.5 border text-xs font-semibold inline-flex items-center gap-1.5 rounded-none transition-colors ${
              is_read_only ? 'opacity-65 cursor-not-allowed' : 'cursor-pointer hover:bg-muted/50'
            } ${has_all_layers ? '' : 'border-border bg-card text-muted-foreground'}`}
          >
            <Icon name={has_all_layers ? 'check' : 'layers'} className="text-current shrink-0" />
            <span>{adm.roleAllLayers}</span>
          </button>

          {!is_read_only && (
            <button
              id="dataview-admin-role-layers-clear"
              type="button"
              data-keep-border="true"
              disabled={!has_all_layers && enabled_total_count === 0}
              onClick={handle_clear_all}
              className="h-[var(--ui-control-height-sm)] px-2 border border-border bg-card text-xs text-muted-foreground hover:text-foreground hover:bg-muted/50 disabled:opacity-50 rounded-none cursor-pointer transition-colors"
            >
              {adm.roleClearAll}
            </button>
          )}
        </div>
      </div>

      <p className="m-0 text-xs text-muted-foreground leading-snug">{adm.roleLayerAccessDesc}</p>

      {/* Search Mapmodes Input */}
      {mapmode_catalogue.length > 0 && (
        <div className="relative flex items-center">
          <Icon
            name="search"
            className="absolute left-2 text-muted-foreground pointer-events-none"
          />
          <Input
            id="dataview-admin-role-mapmodes-search"
            type="text"
            autoComplete="off"
            placeholder={adm.roleMapmodesSearchPlaceholder}
            value={search_query}
            onChange={(arg0_e) => set_search_query(arg0_e.target.value)}
            className="pl-7 pr-7"
          />
          {search_query && (
            <button
              type="button"
              onClick={() => set_search_query('')}
              className="absolute right-1 h-[var(--ui-control-height-sm)] w-[var(--ui-control-height-sm)] inline-flex items-center justify-center text-muted-foreground hover:text-foreground cursor-pointer"
              aria-label={acc.cancel}
            >
              <Icon name="close" className="text-xs" />
            </button>
          )}
        </div>
      )}

      {/* Category Accordions */}
      {grouped_categories.length === 0 ? (
        <div className="p-3 text-center text-xs text-muted-foreground border border-dashed border-border">
          {adm.roleNoMatchingMapmodes}
        </div>
      ) : (
        <div className="space-y-1.5">
          {grouped_categories.map((arg0_group) => {
            let is_open = is_searching || Boolean(expanded_categories[arg0_group.category])
            let cat_enabled_count = has_all_layers
              ? arg0_group.entries.length
              : arg0_group.entries.filter((arg0_e) => allowed_set.has(arg0_e.id)).length

            return (
              <div
                key={arg0_group.category}
                data-admin-mapmode-category={arg0_group.category}
                className="min-w-0 border border-border bg-background/60 rounded-none transition-colors"
              >
                <div className="flex items-center justify-between gap-2 p-2 hover:bg-muted/40 transition-colors">
                  <button
                    type="button"
                    aria-expanded={is_open}
                    onClick={() => toggle_category_open(arg0_group.category)}
                    className="flex-1 min-w-0 flex items-center gap-2 font-bold text-foreground text-[var(--body-font-size)] cursor-pointer select-none text-left"
                  >
                    <Icon
                      name="chevron_right"
                      className={`transition-transform duration-200 text-primary shrink-0 ${
                        is_open ? 'rotate-90' : ''
                      }`}
                    />
                    <span className="truncate">{arg0_group.category}</span>
                    <span className="text-xs font-normal text-muted-foreground tabular-nums shrink-0">
                      ({cat_enabled_count}/{arg0_group.entries.length})
                    </span>
                  </button>

                  {!is_read_only && (
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        data-keep-border="true"
                        onClick={() => handle_set_category(arg0_group.entries, true)}
                        className="h-[var(--ui-control-height-sm)] px-2 border border-border bg-card text-xs text-muted-foreground hover:text-foreground hover:bg-muted/50 rounded-none cursor-pointer transition-colors"
                      >
                        {adm.roleEnableAll}
                      </button>
                      <button
                        type="button"
                        data-keep-border="true"
                        onClick={() => handle_set_category(arg0_group.entries, false)}
                        className="h-[var(--ui-control-height-sm)] px-2 border border-border bg-card text-xs text-muted-foreground hover:text-foreground hover:bg-muted/50 rounded-none cursor-pointer transition-colors"
                      >
                        {adm.roleClearAll}
                      </button>
                    </div>
                  )}
                </div>

                {is_open && (
                  <div className="p-2 border-t border-border/40 grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                    {arg0_group.entries.map((arg0_entry) => {
                      let is_enabled = has_all_layers || allowed_set.has(arg0_entry.id)
                      let badge_style: React.CSSProperties | undefined = is_enabled
                        ? {
                            backgroundColor: 'rgba(60, 150, 60, 0.16)',
                            borderColor: 'rgba(60, 150, 60, 0.5)',
                            color: 'var(--toggled-on-colour)',
                          }
                        : undefined

                      return (
                        <button
                          key={arg0_entry.id}
                          id={`dataview-admin-role-mapmode-${arg0_entry.id}`}
                          type="button"
                          role="switch"
                          aria-checked={is_enabled}
                          disabled={is_read_only}
                          data-admin-mapmode-id={arg0_entry.id}
                          data-keep-border="true"
                          title={`${arg0_entry.name} (${arg0_entry.id})`}
                          onClick={() => handle_toggle_mapmode(arg0_entry.id)}
                          className={`w-full px-2.5 py-1.5 border text-left flex items-center justify-between gap-2 rounded-none transition-colors ${
                            is_read_only ? 'opacity-65 cursor-not-allowed' : 'cursor-pointer hover:bg-muted/40'
                          } border-border bg-card`}
                        >
                          <span className="text-xs font-medium text-foreground truncate min-w-0">
                            {arg0_entry.name}
                          </span>
                          <span
                            style={badge_style}
                            className={`min-w-[72px] px-1.5 py-0.5 text-xs border font-semibold leading-none text-center shrink-0 ${
                              is_enabled ? '' : 'border-border bg-muted/40 text-muted-foreground'
                            }`}
                          >
                            {is_enabled ? adm.rolePrivilegeEnabled : adm.rolePrivilegeDisabled}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
