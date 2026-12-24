/**
 * Reusable JSON Preset Import/Export widget embedded in both Overlay Graph Appearance
 * and Overlay Date Appearance panels.
 *
 * Uses Dataview's canonical `--ui-control-height` / `--ui-control-height-sm` tokens,
 * Karla body typography, Material Icons, and Fira Code strictly inside the JSON code field.
 *
 * @module core/ui/components/overlay_preset_io_section
 */

import React, { useRef, useState } from 'react'
import type { OverlayDateConfig, OverlayGraphConfig } from '@framework/geopng/types.ts'
import {
  buildOverlayPresetJson,
  copyOverlayPresetToClipboard,
  downloadOverlayPresetJson,
  parseAndSanitiseOverlayPreset,
  type OverlayPresetScope,
} from '@framework/overlay_graph/overlay_preset_io.ts'
import { Icon } from '@ui/components/icon'
import { useLocalisation } from '@localisation'

export interface OverlayPresetIoSectionProps {
  defaultScope?: OverlayPresetScope
  overlayDateConfig?: OverlayDateConfig
  overlayGraphConfig?: OverlayGraphConfig
  setOverlayDateConfig?: React.Dispatch<React.SetStateAction<OverlayDateConfig>>
  setOverlayGraphConfig?: React.Dispatch<React.SetStateAction<OverlayGraphConfig>>
}

let ACTIVE_BTN = 'bg-primary text-primary-foreground border-primary font-bold'
let INACTIVE_BTN = 'bg-background hover:bg-muted text-muted-foreground hover:text-foreground border-border'


/**
 * Compact JSON Preset Export (download + clipboard) and Import (file upload + paste) control block.
 *
 * @param {OverlayPresetIoSectionProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export function OverlayPresetIoSection (arg0_props: OverlayPresetIoSectionProps): React.ReactElement {
  //Convert from parameters
  let date_cfg = arg0_props.overlayDateConfig
  let graph_cfg = arg0_props.overlayGraphConfig
  let has_both = Boolean(graph_cfg && date_cfg)
  let initial_scope: OverlayPresetScope = arg0_props.defaultScope || (has_both ? 'both' : (graph_cfg ? 'graph' : 'date'))
  let set_date_cfg = arg0_props.setOverlayDateConfig
  let set_graph_cfg = arg0_props.setOverlayGraphConfig

  //Declare local instance variables
  let file_input_ref = useRef<HTMLInputElement>(null)
  let [paste_open, set_paste_open] = useState<boolean>(false)
  let [paste_text, set_paste_text] = useState<string>('')
  let [scope, set_scope] = useState<OverlayPresetScope>(initial_scope)
  let [status_msg, set_status_msg] = useState<{ isError: boolean; text: string } | null>(null)
  let { t } = useLocalisation()
  let og_t = t.overlayGraph!

  let effective_scope: OverlayPresetScope = has_both
    ? scope
    : (graph_cfg ? 'graph' : 'date')

  //Function body
  let flashStatus = (arg0_text: string, arg1_is_error: boolean = false) => {
    set_status_msg({ isError: arg1_is_error, text: arg0_text })
    setTimeout(() => {
      set_status_msg((arg0_prev) => (arg0_prev?.text === arg0_text ? null : arg0_prev))
    }, 3600)
  }

  let applyRawJson = (arg0_raw: string) => {
    let result = parseAndSanitiseOverlayPreset(arg0_raw, graph_cfg, date_cfg, effective_scope)
    if (result.error) {
      flashStatus(result.error, true)
      return
    }
    if (result.nextGraph && set_graph_cfg)
      set_graph_cfg(result.nextGraph)
    if (result.nextDate && set_date_cfg)
      set_date_cfg(result.nextDate)

    set_paste_open(false)
    set_paste_text('')
    flashStatus(og_t.presetImportSuccess || 'Preset imported.', false)
  }

  let handleDownload = () => {
    let json = buildOverlayPresetJson(graph_cfg, date_cfg, effective_scope)
    let suffix = effective_scope === 'both' ? 'graph_date' : effective_scope
    downloadOverlayPresetJson(json, `dataview_overlay_${suffix}_${new Date().toISOString().slice(0, 10)}.json`)
    flashStatus(og_t.presetExported || 'Preset exported to JSON.', false)
  }

  let handleCopy = async () => {
    let json = buildOverlayPresetJson(graph_cfg, date_cfg, effective_scope)
    let ok = await copyOverlayPresetToClipboard(json)
    flashStatus(
      ok ? (og_t.presetCopied || 'JSON copied to clipboard.') : (og_t.presetCopyFailed || 'Clipboard unavailable.'),
      !ok
    )
  }

  let handleFileChange = (arg0_e: React.ChangeEvent<HTMLInputElement>) => {
    let file = arg0_e.target.files?.[0]
    arg0_e.target.value = ''
    if (!file)
      return
    let reader = new FileReader()
    reader.onload = () => {
      applyRawJson(String(reader.result || ''))
    }
    reader.onerror = () => {
      flashStatus('Failed reading JSON file.', true)
    }
    reader.readAsText(file)
  }

  //Return statement
  return (
    <div className="space-y-2 text-xs font-sans">
      {/* Scope Selector (only when both Graph and Date settings are wired) */}
      {has_both && (
        <div className="grid grid-cols-3 gap-1">
          {([
            { id: 'both' as const, label: og_t.presetScopeBoth || 'Graph/Date' },
            { id: 'graph' as const, label: og_t.presetScopeGraph || 'Graph' },
            { id: 'date' as const, label: og_t.presetScopeDate || 'Date' },
          ]).map((arg0_opt) => {
            let active = effective_scope === arg0_opt.id
            return (
              <button
                key={arg0_opt.id}
                type="button"
                data-flat-control={active ? undefined : 'true'}
                onClick={() => set_scope(arg0_opt.id)}
                className={`h-[var(--ui-control-height-sm)] px-1.5 inline-flex items-center justify-center text-xs leading-none border rounded-none cursor-pointer transition-colors truncate ${
                  active ? ACTIVE_BTN : INACTIVE_BTN
                }`}
              >
                {arg0_opt.label}
              </button>
            )
          })}
        </div>
      )}

      {/* Export / Copy / Import File / Paste Buttons */}
      <div className="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          data-overlay-preset-export="true"
          onClick={handleDownload}
          className="h-[var(--ui-control-height)] px-2 inline-flex items-center justify-center gap-1.5 text-xs font-medium border border-border bg-background hover:bg-muted text-foreground rounded-none cursor-pointer transition-colors"
        >
          <Icon name="download" size={14} className="text-primary shrink-0" />
          <span className="truncate">{og_t.exportJson || 'Export JSON'}</span>
        </button>

        <button
          type="button"
          data-overlay-preset-import="true"
          onClick={() => file_input_ref.current?.click()}
          className="h-[var(--ui-control-height)] px-2 inline-flex items-center justify-center gap-1.5 text-xs font-medium border border-border bg-background hover:bg-muted text-foreground rounded-none cursor-pointer transition-colors"
        >
          <Icon name="upload" size={14} className="text-primary shrink-0" />
          <span className="truncate">{og_t.importJson || 'Import JSON'}</span>
        </button>

        <button
          type="button"
          onClick={() => { void handleCopy() }}
          className="h-[var(--ui-control-height-sm)] px-2 inline-flex items-center justify-center gap-1 text-xs font-medium border border-border bg-background hover:bg-muted text-muted-foreground hover:text-foreground rounded-none cursor-pointer transition-colors"
        >
          <Icon name="content_copy" size={13} className="shrink-0" />
          <span className="truncate">{og_t.copyJson || 'Copy JSON'}</span>
        </button>

        <button
          type="button"
          data-overlay-preset-paste-toggle="true"
          onClick={() => set_paste_open((arg0_prev) => !arg0_prev)}
          className={`h-[var(--ui-control-height-sm)] px-2 inline-flex items-center justify-center gap-1 text-xs font-medium border rounded-none cursor-pointer transition-colors ${
            paste_open ? ACTIVE_BTN : 'border-border bg-background hover:bg-muted text-muted-foreground hover:text-foreground'
          }`}
        >
          <Icon name="data_object" size={13} className="shrink-0" />
          <span className="truncate">{og_t.pasteJson || 'Paste JSON'}</span>
        </button>
      </div>

      <input
        ref={file_input_ref}
        type="file"
        accept="application/json,.json"
        onChange={handleFileChange}
        className="hidden"
      />

      {paste_open && (
        <div className="space-y-1.5 pt-1 border-t border-border/60">
          <textarea
            data-overlay-preset-textarea="true"
            value={paste_text}
            onChange={(arg0_e) => set_paste_text(arg0_e.target.value)}
            placeholder='{"schema":"dataview_overlay_preset_v1",...}'
            rows={4}
            className="w-full p-1.5 text-xs font-mono bg-background border border-border text-foreground rounded-none resize-y focus:outline-none focus:border-primary"
          />
          <button
            type="button"
            data-overlay-preset-apply="true"
            onClick={() => applyRawJson(paste_text)}
            className="w-full h-[var(--ui-control-height)] px-2 inline-flex items-center justify-center gap-1.5 text-xs font-bold bg-primary text-primary-foreground border border-primary hover:brightness-110 rounded-none cursor-pointer transition-all"
          >
            <Icon name="check" size={14} />
            <span>{og_t.applyPreset || 'Apply JSON Preset'}</span>
          </button>
        </div>
      )}

      {status_msg && (
        <div
          className={`px-2 py-1 text-xs border ${
            status_msg.isError
              ? 'border-primary/80 bg-primary/15 text-foreground'
              : 'border-emerald-600/70 bg-emerald-600/15 text-foreground'
          }`}
        >
          {status_msg.text}
        </div>
      )}
    </div>
  )
}

export default OverlayPresetIoSection
