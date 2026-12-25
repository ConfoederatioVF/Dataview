/**
 * Compact Import Settings / Export Settings row embedded directly above the
 * Reset Default button inside the Map Display Settings flyout.
 *
 * Uses canonical Dataview Button primitives, Material Icons (`upload` / `download`),
 * Karla typography, and `:root` theme palette tokens.
 *
 * @module core/ui/topbar/map_settings_io_row
 */

import React, { useEffect, useRef, useState } from 'react'
import { Button } from '@ui/components/button'
import { Icon } from '@ui/components/icon'
import { useLocalisation } from '@localisation'

export interface MapSettingsIoRowProps {
  onExportSettings?: () => boolean
  onImportSettings?: (arg0_raw_json: string) => { error?: string; ok: boolean }
}

type SettingsIoStatusKind = 'export_failed' | 'exported' | 'import_error' | 'imported' | 'read_error'

interface SettingsIoStatusState {
  detail?: string
  isError: boolean
  kind: SettingsIoStatusKind
}


/**
 * Renders the side-by-side Import Settings / Export Settings action row with file picker
 * and brief locale-reactive confirmation/error feedback.
 *
 * @param {MapSettingsIoRowProps} arg0_props
 *
 * @returns {React.ReactElement | null}
 */
export function MapSettingsIoRow (arg0_props: MapSettingsIoRowProps): React.ReactElement | null {
  //Convert from parameters
  let on_export_settings = arg0_props.onExportSettings
  let on_import_settings = arg0_props.onImportSettings

  //Declare local instance variables
  let file_input_ref = useRef<HTMLInputElement>(null)
  let [status_state, set_status_state] = useState<SettingsIoStatusState | null>(null)
  let status_timer_ref = useRef<ReturnType<typeof setTimeout> | null>(null)
  let { formatString, t } = useLocalisation()

  //Function body
  useEffect(() => {
    return () => {
      if (status_timer_ref.current)
        clearTimeout(status_timer_ref.current)
    }
  }, [])

  //Guard clauses
  if (!on_export_settings && !on_import_settings)
    return null

  let flash_status = (arg0_next: SettingsIoStatusState) => {
    if (status_timer_ref.current) {
      clearTimeout(status_timer_ref.current)
      status_timer_ref.current = null
    }
    set_status_state(arg0_next)
    status_timer_ref.current = setTimeout(() => {
      status_timer_ref.current = null
      set_status_state((arg0_prev) => (arg0_prev === arg0_next ? null : arg0_prev))
    }, 3500)
  }

  let handle_export = () => {
    if (!on_export_settings)
      return
    let ok = on_export_settings()
    if (ok)
      flash_status({ isError: false, kind: 'exported' })
    else
      flash_status({ isError: true, kind: 'export_failed' })
  }

  let handle_file_change = (arg0_e: React.ChangeEvent<HTMLInputElement>) => {
    let file = arg0_e.target.files?.[0]
    arg0_e.target.value = ''
    if (!file || !on_import_settings)
      return

    let reader = new FileReader()
    reader.onload = () => {
      let res = on_import_settings(String(reader.result || ''))
      if (res.ok)
        flash_status({ isError: false, kind: 'imported' })
      else
        flash_status({ detail: res.error || 'Invalid JSON.', isError: true, kind: 'import_error' })
    }
    reader.onerror = () => {
      flash_status({ isError: true, kind: 'read_error' })
    }
    reader.readAsText(file)
  }

  let status_text = ''
  if (status_state) {
    if (status_state.kind === 'exported')
      status_text = t.settings.settingsExported || 'Settings exported to JSON.'
    else if (status_state.kind === 'export_failed')
      status_text = t.settings.settingsExportFailed || 'Failed to export settings.'
    else if (status_state.kind === 'imported')
      status_text = t.settings.settingsImported || 'Settings imported.'
    else if (status_state.kind === 'import_error')
      status_text = formatString(t.settings.settingsImportError || 'Import failed: £1£', status_state.detail || 'Invalid JSON.')
    else
      status_text = t.settings.settingsReadError || 'Failed reading settings file.'
  }

  //Return statement
  return (
    <div className="space-y-1.5">
      <div className="grid grid-cols-2 gap-1">
        {on_import_settings && (
          <Button
            id="dataview-import-settings-btn"
            type="button"
            variant="outline"
            onClick={() => file_input_ref.current?.click()}
            title={t.settings.importSettingsTooltip || 'Import full app state (LocalStorage and URL state) from a JSON file.'}
            className="w-full min-w-0 h-8 px-1 rounded-none border-border bg-background/80 hover:bg-muted text-[var(--body-font-size)] text-foreground gap-1"
          >
            <Icon name="upload" size="0.9rem" className="shrink-0" />
            <span className="truncate">{t.settings.importSettings || 'Import Settings'}</span>
          </Button>
        )}
        {on_export_settings && (
          <Button
            id="dataview-export-settings-btn"
            type="button"
            variant="outline"
            onClick={handle_export}
            title={t.settings.exportSettingsTooltip || 'Export full app state (LocalStorage and URL state) to a JSON file.'}
            className="w-full min-w-0 h-8 px-1 rounded-none border-border bg-background/80 hover:bg-muted text-[var(--body-font-size)] text-foreground gap-1"
          >
            <Icon name="download" size="0.9rem" className="shrink-0" />
            <span className="truncate">{t.settings.exportSettings || 'Export Settings'}</span>
          </Button>
        )}
      </div>

      <input
        ref={file_input_ref}
        id="dataview-import-settings-input"
        type="file"
        accept="application/json,.json"
        onChange={handle_file_change}
        className="hidden"
      />

      {status_state && status_text && (
        <div
          role="status"
          className={`px-2 py-1 text-[var(--body-font-size)] leading-snug border ${
            status_state.isError
              ? 'border-primary/80 bg-primary/15 text-foreground'
              : 'border-[var(--toggled-on-colour)]/70 bg-[var(--toggled-on-colour)]/15 text-foreground'
          }`}
        >
          {status_text}
        </div>
      )}
    </div>
  )
}

export default MapSettingsIoRow
