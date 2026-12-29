import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CityFullRecord, CityPoint } from '@framework/geopng/types.ts'
import type { HistoricalBorderFeature } from '@server/AtlasBordersService'
import { getBinaryIdMap, materializeBinaryFeature, type SubadminBinarySlice } from '@framework/atlas/dvsb_format.ts'
import { getNextTopZIndex } from '@ui/components/window'
import type { MapmodeSettingsKey } from '@ui/rightbar/mapmodes/mapmode_settings_popout'

export type FloatingInfoPanelItem =
  | {
    anchorCoord?: [number, number] | null
    anchorScreen?: { x: number; y: number } | null
    cascadeIndex: number
    cityKey: string
    cityPoint: CityPoint | CityFullRecord
    focusPulse: number
    id: string
    lastTriggeredAt: number
    type: 'city'
    zIndex: number
  }
  | {
    anchorCoord?: [number, number] | null
    anchorScreen?: { x: number; y: number } | null
    cascadeIndex: number
    feature: HistoricalBorderFeature
    featureKey: string
    focusPulse: number
    id: string
    lastTriggeredAt: number
    type: 'country'
    zIndex: number
  }
  | {
    cascadeIndex: number
    focusPulse: number
    id: string
    lastTriggeredAt: number
    type: 'display_settings'
    zIndex: number
  }
  | {
    anchorScreen?: { x: number; y: number } | null
    cascadeIndex: number
    focusPulse: number
    icon: string
    id: string
    lastTriggeredAt: number
    settingsKey: MapmodeSettingsKey
    title: string
    type: 'mapmode_settings'
    zIndex: number
  }
  | {
    anchorCoord?: [number, number] | null
    anchorScreen?: { x: number; y: number } | null
    cascadeIndex: number
    focusPulse: number
    id: string
    initialBucket?: string
    initialIndicator?: string
    label?: string
    lastTriggeredAt: number
    sourceLabel?: string
    territoryId: string
    type: 'rsna'
    zIndex: number
  }

/**
 * Normalises a historical border feature's canonical entity key for deduplication.
 *
 * @param {HistoricalBorderFeature} arg0_feature
 *
 * @returns {string}
 */
export function getCountryFeaturePanelKey (arg0_feature: HistoricalBorderFeature): string {
  if (arg0_feature.properties?.is_drawn)
    return 'drawn_polygon'
  let raw_id = arg0_feature.id || arg0_feature.properties?.id || arg0_feature.properties?.name || ''
  let clean = String(raw_id).replace(/^(naissance_|detailed_|defacto_|dejure_)/, '').trim()

  //Return statement
  return clean || String(arg0_feature.properties?.name || 'unknown')
}


/**
 * Manages an uncapped, deduplicated stack of concurrent draggable information popups across cities,
 * historical borders/subadmins, and rSNA masks.
 *
 * @param {{ bordersData?: { features?: any[] } | null; onClosePanels?: (arg0_closed: FloatingInfoPanelItem[], arg1_remaining: FloatingInfoPanelItem[]) => void }} arg0_options
 *
 * @returns {object}
 */
export function useFloatingInfoPanels (arg0_options?: {
  bordersData?: { binary?: SubadminBinarySlice; features?: any[] } | null
  escapeDisabled?: boolean
  onClosePanels?: (arg0_closed: FloatingInfoPanelItem[], arg1_remaining: FloatingInfoPanelItem[]) => void
}) {
  let borders_data = arg0_options?.bordersData
  let escape_disabled = Boolean(arg0_options?.escapeDisabled)

  //Declare local instance variables
  let [focused_panel_id, set_focused_panel_id] = useState<string | null>(null)
  let last_cursor_screen_ref = useRef<{ x: number; y: number } | null>(null)
  let on_close_panels_ref = useRef(arg0_options?.onClosePanels)
  on_close_panels_ref.current = arg0_options?.onClosePanels
  let [open_panels, set_open_panels] = useState<FloatingInfoPanelItem[]>([])
  let open_panels_ref = useRef<FloatingInfoPanelItem[]>(open_panels)
  open_panels_ref.current = open_panels

  //Track last viewport click coordinates so newly opened windows always default to cursor position
  useEffect(() => {
    if (typeof window === 'undefined')
      return
    let record_pointer = function (arg0_e: MouseEvent) {
      if (Number.isFinite(arg0_e.clientX) && Number.isFinite(arg0_e.clientY))
        last_cursor_screen_ref.current = { x: arg0_e.clientX, y: arg0_e.clientY }
    }
    window.addEventListener('pointerdown', record_pointer, true)
    window.addEventListener('mousedown', record_pointer, true)
    return () => {
      window.removeEventListener('pointerdown', record_pointer, true)
      window.removeEventListener('mousedown', record_pointer, true)
    }
  }, [])

  let focus_panel = useCallback((arg0_id: string) => {
    let next_z = getNextTopZIndex()
    set_open_panels((arg0_prev) => arg0_prev.map((arg0_p) => (
      arg0_p.id === arg0_id
        ? { ...arg0_p, zIndex: next_z }
        : arg0_p
    )))
    set_focused_panel_id(arg0_id)
  }, [])

  let close_panel = useCallback((arg0_id: string) => {
    let current = open_panels_ref.current
    let closing = current.filter((arg0_p) => arg0_p.id === arg0_id)
    let next = current.filter((arg0_p) => arg0_p.id !== arg0_id)
    open_panels_ref.current = next
    set_open_panels(next)
    if (next.length === 0) {
      set_focused_panel_id(null)
    } else {
      let top = next.reduce((arg0_best, arg1_cur) => (arg1_cur.zIndex > arg0_best.zIndex ? arg1_cur : arg0_best), next[0])
      set_focused_panel_id(top.id)
    }
    if (closing.length > 0 && on_close_panels_ref.current)
      on_close_panels_ref.current(closing, next)
  }, [])

  let close_panel_silent = useCallback((arg0_id: string) => {
    let current = open_panels_ref.current
    if (!current.some((arg0_p) => arg0_p.id === arg0_id))
      return
    let next = current.filter((arg0_p) => arg0_p.id !== arg0_id)
    open_panels_ref.current = next
    set_open_panels(next)
    if (next.length === 0) {
      set_focused_panel_id(null)
    } else {
      let top = next.reduce((arg0_best, arg1_cur) => (arg1_cur.zIndex > arg0_best.zIndex ? arg1_cur : arg0_best), next[0])
      set_focused_panel_id(top.id)
    }
  }, [])

  let close_all_panels = useCallback(() => {
    let current = open_panels_ref.current
    open_panels_ref.current = []
    set_open_panels([])
    set_focused_panel_id(null)
    if (current.length > 0 && on_close_panels_ref.current)
      on_close_panels_ref.current(current, [])
  }, [])

  let open_city_panel = useCallback((
    arg0_city: CityPoint | CityFullRecord,
    arg1_coord?: [number, number] | null,
    arg2_screen?: { x: number; y: number } | null
  ) => {
    let c_key = String(arg0_city.key || arg0_city.id || '')
    if (!c_key)
      return
    let panel_id = `city:${c_key}`
    let next_z = getNextTopZIndex()
    let now = Date.now()

    set_open_panels((arg0_prev) => {
      let existing = arg0_prev.find((arg0_p) => arg0_p.id === panel_id)
      if (existing) {
        let should_pulse = (now - existing.lastTriggeredAt) > 250
        return arg0_prev.map((arg0_p) => (
          arg0_p.id === panel_id
            ? {
                ...arg0_p,
                cityPoint: arg0_city,
                focusPulse: should_pulse ? arg0_p.focusPulse + 1 : arg0_p.focusPulse,
                lastTriggeredAt: now,
                zIndex: next_z,
              }
            : arg0_p
        ))
      }
      return [
        ...arg0_prev,
        {
          anchorCoord: arg1_coord || null,
          anchorScreen: arg2_screen || last_cursor_screen_ref.current,
          cascadeIndex: arg0_prev.length,
          cityKey: c_key,
          cityPoint: arg0_city,
          focusPulse: 0,
          id: panel_id,
          lastTriggeredAt: now,
          type: 'city',
          zIndex: next_z,
        },
      ]
    })
    set_focused_panel_id(panel_id)
  }, [])

  let open_country_panel = useCallback((
    arg0_feature: HistoricalBorderFeature,
    arg1_coord?: [number, number] | null,
    arg2_screen?: { x: number; y: number } | null
  ) => {
    let f_key = getCountryFeaturePanelKey(arg0_feature)
    let panel_id = `country:${f_key}`
    let next_z = getNextTopZIndex()
    let now = Date.now()

    set_open_panels((arg0_prev) => {
      let existing = arg0_prev.find((arg0_p) => arg0_p.id === panel_id)
      if (existing) {
        let should_pulse = (now - existing.lastTriggeredAt) > 250
        return arg0_prev.map((arg0_p) => (
          arg0_p.id === panel_id
            ? {
                ...arg0_p,
                feature: arg0_feature,
                focusPulse: should_pulse ? arg0_p.focusPulse + 1 : arg0_p.focusPulse,
                lastTriggeredAt: now,
                zIndex: next_z,
              }
            : arg0_p
        ))
      }
      return [
        ...arg0_prev,
        {
          anchorCoord: arg1_coord || null,
          anchorScreen: arg2_screen || last_cursor_screen_ref.current,
          cascadeIndex: arg0_prev.length,
          feature: arg0_feature,
          featureKey: f_key,
          focusPulse: 0,
          id: panel_id,
          lastTriggeredAt: now,
          type: 'country',
          zIndex: next_z,
        },
      ]
    })
    set_focused_panel_id(panel_id)
  }, [])

  let open_rsna_panel = useCallback((
    arg0_territory_id: string,
    arg1_coord?: [number, number] | null,
    arg2_screen?: { x: number; y: number } | null,
    arg3_label?: string,
    arg4_source_label?: string,
    arg5_focus?: { bucket?: string; indicator?: string }
  ) => {
    let tid = String(arg0_territory_id || '').trim()
    if (!tid)
      return
    let panel_id = `rsna:${tid}`
    let next_z = getNextTopZIndex()
    let now = Date.now()

    set_open_panels((arg0_prev) => {
      let existing = arg0_prev.find((arg0_p) => arg0_p.id === panel_id)
      if (existing) {
        let should_pulse = (now - existing.lastTriggeredAt) > 250
        return arg0_prev.map((arg0_p) => (
          arg0_p.id === panel_id
            ? {
                ...arg0_p,
                focusPulse: should_pulse ? arg0_p.focusPulse + 1 : arg0_p.focusPulse,
                initialBucket: arg5_focus?.bucket || (arg0_p as any).initialBucket,
                initialIndicator: arg5_focus?.indicator || (arg0_p as any).initialIndicator,
                label: arg3_label || (arg0_p as any).label,
                lastTriggeredAt: now,
                sourceLabel: arg4_source_label || (arg0_p as any).sourceLabel,
                zIndex: next_z,
              }
            : arg0_p
        ))
      }
      return [
        ...arg0_prev,
        {
          anchorCoord: arg1_coord || null,
          anchorScreen: arg2_screen || last_cursor_screen_ref.current,
          cascadeIndex: arg0_prev.length,
          focusPulse: 0,
          id: panel_id,
          initialBucket: arg5_focus?.bucket,
          initialIndicator: arg5_focus?.indicator,
          label: arg3_label,
          lastTriggeredAt: now,
          sourceLabel: arg4_source_label,
          territoryId: tid,
          type: 'rsna',
          zIndex: next_z,
        },
      ]
    })
    set_focused_panel_id(panel_id)
  }, [])

  let open_display_settings_panel = useCallback(() => {
    let panel_id = 'display_settings'
    let next_z = getNextTopZIndex()
    let now = Date.now()

    set_open_panels((arg0_prev) => {
      let existing = arg0_prev.find((arg0_p) => arg0_p.id === panel_id)
      if (existing) {
        let should_pulse = (now - existing.lastTriggeredAt) > 250
        return arg0_prev.map((arg0_p) => (
          arg0_p.id === panel_id
            ? {
                ...arg0_p,
                focusPulse: should_pulse ? arg0_p.focusPulse + 1 : arg0_p.focusPulse,
                lastTriggeredAt: now,
                zIndex: next_z,
              }
            : arg0_p
        ))
      }
      return [
        ...arg0_prev,
        {
          cascadeIndex: arg0_prev.length,
          focusPulse: 0,
          id: panel_id,
          lastTriggeredAt: now,
          type: 'display_settings',
          zIndex: next_z,
        },
      ]
    })
    set_focused_panel_id(panel_id)
  }, [])

  let open_mapmode_settings_panel = useCallback((
    arg0_key: MapmodeSettingsKey,
    arg1_title: string,
    arg2_icon: string,
    arg3_screen?: { x: number; y: number } | null,
    arg4_toggle_if_open: boolean = false
  ) => {
    let key = arg0_key
    if (!key)
      return
    let panel_id = `mapmode_settings:${key}`

    if (arg4_toggle_if_open && open_panels_ref.current.some((arg0_p) => arg0_p.id === panel_id)) {
      close_panel(panel_id)
      return
    }

    let next_z = getNextTopZIndex()
    let now = Date.now()
    set_open_panels((arg0_prev) => {
      let existing = arg0_prev.find((arg0_p) => arg0_p.id === panel_id)
      if (existing) {
        let should_pulse = (now - existing.lastTriggeredAt) > 250
        return arg0_prev.map((arg0_p) => (
          arg0_p.id === panel_id
            ? {
                ...arg0_p,
                focusPulse: should_pulse ? arg0_p.focusPulse + 1 : arg0_p.focusPulse,
                icon: arg2_icon || (arg0_p as any).icon,
                lastTriggeredAt: now,
                title: arg1_title || (arg0_p as any).title,
                zIndex: next_z,
              }
            : arg0_p
        ))
      }
      return [
        ...arg0_prev,
        {
          anchorScreen: arg3_screen !== undefined ? arg3_screen : last_cursor_screen_ref.current,
          cascadeIndex: arg0_prev.length,
          focusPulse: 0,
          icon: arg2_icon || 'tune',
          id: panel_id,
          lastTriggeredAt: now,
          settingsKey: key,
          title: arg1_title || key,
          type: 'mapmode_settings',
          zIndex: next_z,
        },
      ]
    })
    set_focused_panel_id(panel_id)
  }, [close_panel])

  let close_mapmode_settings_panels_not_in = useCallback((arg0_active_keys: Set<string>) => {
    let current = open_panels_ref.current
    let has_stale = current.some(
      (arg0_p) => arg0_p.type === 'mapmode_settings' && !arg0_active_keys.has(arg0_p.settingsKey)
    )
    if (!has_stale)
      return
    let closing = current.filter(
      (arg0_p) => arg0_p.type === 'mapmode_settings' && !arg0_active_keys.has(arg0_p.settingsKey)
    )
    let next = current.filter(
      (arg0_p) => arg0_p.type !== 'mapmode_settings' || arg0_active_keys.has(arg0_p.settingsKey)
    )
    open_panels_ref.current = next
    set_open_panels(next)
    if (next.length === 0) {
      set_focused_panel_id(null)
    } else {
      let top = next.reduce((arg0_best, arg1_cur) => (arg1_cur.zIndex > arg0_best.zIndex ? arg1_cur : arg0_best), next[0])
      set_focused_panel_id(top.id)
    }
    if (closing.length > 0 && on_close_panels_ref.current)
      on_close_panels_ref.current(closing, next)
  }, [])

  //Sync open historical country panels cleanly when borders refresh across timeline years
  useEffect(() => {
    if (open_panels_ref.current.length === 0 || !open_panels_ref.current.some((arg0_p) => arg0_p.type === 'country'))
      return
    let bin = borders_data?.binary
    let feats = borders_data?.features
    if ((!bin || bin.feature_count === 0) && (!Array.isArray(feats) || feats.length === 0))
      return
    set_open_panels((arg0_prev) => {
      if (arg0_prev.length === 0 || !arg0_prev.some((arg0_p) => arg0_p.type === 'country'))
        return arg0_prev
      let id_map = bin ? getBinaryIdMap(bin) : null
      let changed = false
      let next = arg0_prev.map((arg0_p) => {
        if (arg0_p.type !== 'country' || arg0_p.feature?.properties?.is_drawn)
          return arg0_p
        let updated: any = null
        if (bin && id_map) {
          let f_idx = id_map.get(arg0_p.featureKey)
          if (f_idx !== undefined)
            updated = materializeBinaryFeature(bin, f_idx)
        } else if (Array.isArray(feats)) {
          updated = feats.find((arg0_f: any) => getCountryFeaturePanelKey(arg0_f) === arg0_p.featureKey)
        }
        if (updated && updated !== arg0_p.feature) {
          changed = true
          return { ...arg0_p, feature: updated }
        }
        return arg0_p
      })
      return changed ? next : arg0_prev
    })
  }, [borders_data])

  //Close frontmost focused popup on Escape when not typing inside an input/textarea/select
  useEffect(() => {
    if (typeof window === 'undefined' || open_panels.length === 0 || escape_disabled)
      return
    let handle_key_down = function (arg0_e: KeyboardEvent) {
      if (arg0_e.key !== 'Escape')
        return
      let active_tag = (document.activeElement?.tagName || '').toLowerCase()
      if (active_tag === 'input' || active_tag === 'textarea' || active_tag === 'select')
        return
      let target_id = focused_panel_id
      if (!target_id && open_panels.length > 0) {
        let top = open_panels.reduce((arg0_best, arg1_cur) => (arg1_cur.zIndex > arg0_best.zIndex ? arg1_cur : arg0_best), open_panels[0])
        target_id = top.id
      }
      if (target_id)
        close_panel(target_id)
    }
    window.addEventListener('keydown', handle_key_down)
    return () => window.removeEventListener('keydown', handle_key_down)
  }, [open_panels, focused_panel_id, close_panel, escape_disabled])

  //Return statement
  return useMemo(() => ({
    closeAllPanels: close_all_panels,
    closeMapmodeSettingsPanelsNotIn: close_mapmode_settings_panels_not_in,
    closePanel: close_panel,
    closePanelSilent: close_panel_silent,
    focusedPanelId: focused_panel_id,
    focusPanel: focus_panel,
    openCityPanel: open_city_panel,
    openCountryPanel: open_country_panel,
    openDisplaySettingsPanel: open_display_settings_panel,
    openMapmodeSettingsPanel: open_mapmode_settings_panel,
    openPanels: open_panels,
    openRsnaPanel: open_rsna_panel,
  }), [
    close_all_panels,
    close_mapmode_settings_panels_not_in,
    close_panel,
    close_panel_silent,
    focus_panel,
    focused_panel_id,
    open_city_panel,
    open_country_panel,
    open_display_settings_panel,
    open_mapmode_settings_panel,
    open_panels,
    open_rsna_panel,
  ])
}
