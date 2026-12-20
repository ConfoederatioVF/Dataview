/**
 * Anchored Share Link popover offering a toggle between the default Public Hash
 * URL (`/v/<hash>`, <= 64 characters) and the shared-only Semantic URL
 * (`/@lat,lng,zoomz?t=...`).
 *
 * Rendered via `createPortal(..., document.body)` so it is never clipped by the
 * sidebar's `overflow-hidden` frame on desktop, collapsed sidebar, or mobile.
 *
 * @module core/ui/leftbar/share_url_popover
 */

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { UI_BREAKPOINTS } from '@framework/utils/ui_layout'
import { Button } from '@ui/components/button'
import { Icon } from '@ui/components/icon'
import { Input } from '@ui/components/input'
import type { PinShareUrlResult, ShareLinksBundle } from '@ui/use_app_url_sync'
import { useLocalisation } from '@localisation'

export type ShareUrlMode = 'hash' | 'semantic'

export interface ShareUrlPopoverProps {
  anchorRef: React.RefObject<HTMLButtonElement | null>
  getCurrentShareLinks?: () => ShareLinksBundle
  isMobile?: boolean
  isOpen: boolean
  onClose: () => void
  pinCurrentShareUrlAsync?: () => Promise<PinShareUrlResult>
  subscribeShareLinksChange?: (arg0_listener: () => void) => () => void
}

interface ShareUrlPopoverBodyProps {
  anchorRef: React.RefObject<HTMLButtonElement | null>
  getCurrentShareLinks?: () => ShareLinksBundle
  isMobile?: boolean
  onClose: () => void
  pinCurrentShareUrlAsync?: () => Promise<PinShareUrlResult>
  subscribeShareLinksChange?: (arg0_listener: () => void) => () => void
}


/**
 * Copies a text string to the clipboard with a reliable fallback for non-HTTPS local origins.
 *
 * @param {string} arg0_text
 *
 * @returns {Promise<boolean>}
 */
async function copyTextToClipboardAsync (arg0_text: string): Promise<boolean> {
  //Convert from parameters
  let text = String(arg0_text || '')

  //Guard clauses
  if (!text || typeof document === 'undefined')
    return false

  //Function body
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {}

  try {
    let textarea = document.createElement('textarea')
    textarea.value = text
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.left = '-9999px'
    textarea.style.top = '0'
    document.body.appendChild(textarea)
    textarea.focus()
    textarea.select()
    let copied = document.execCommand('copy')
    document.body.removeChild(textarea)
    return Boolean(copied)
  } catch {
    return false
  }
}


/**
 * Mounted inner body for `ShareUrlPopover` so each open starts cleanly in default Public Hash mode.
 *
 * @param {ShareUrlPopoverBodyProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
let ShareUrlPopoverBody: React.FC<ShareUrlPopoverBodyProps> = function (arg0_props) {
  //Convert from parameters
  let anchor_ref = arg0_props.anchorRef
  let get_current_share_links = arg0_props.getCurrentShareLinks
  let is_mobile_prop = Boolean(arg0_props.isMobile)
  let on_close = arg0_props.onClose
  let pin_current_share_url_async = arg0_props.pinCurrentShareUrlAsync
  let subscribe_share_links_change = arg0_props.subscribeShareLinksChange

  //Declare local instance variables
  let [copied, set_copied] = useState<boolean>(false)
  let copied_timer_ref = useRef<ReturnType<typeof setTimeout> | null>(null)
  let input_ref = useRef<HTMLInputElement | null>(null)
  let [is_copying, set_is_copying] = useState<boolean>(false)
  let [is_viewport_mobile, set_is_viewport_mobile] = useState<boolean>(() => (
    typeof window !== 'undefined' ? window.innerWidth < UI_BREAKPOINTS.mobile : is_mobile_prop
  ))
  let [links, set_links] = useState<ShareLinksBundle | null>(() => (
    get_current_share_links ? get_current_share_links() : null
  ))
  let { locale, t } = useLocalisation()
  let [mode, set_mode] = useState<ShareUrlMode>('hash')
  let [pin_error, set_pin_error] = useState<boolean>(false)
  let pin_promise_ref = useRef<Promise<PinShareUrlResult> | null>(null)
  let pinned_semantic_ref = useRef<string>('')
  let popover_ref = useRef<HTMLDivElement | null>(null)
  let [position, set_position] = useState<{ left: number; top: number; width: number }>({
    left: 12,
    top: 84,
    width: 388,
  })
  let is_mobile = is_mobile_prop || is_viewport_mobile

  //Function body
  let trigger_pin_async = useCallback((arg0_semantic_path?: string) => {
    if (!pin_current_share_url_async)
      return
    if (arg0_semantic_path && pinned_semantic_ref.current === arg0_semantic_path)
      return

    let p = pin_current_share_url_async().then((arg0_res) => {
      if (pin_promise_ref.current === p)
        pin_promise_ref.current = null
      if (arg0_res.ok) {
        pinned_semantic_ref.current = arg0_res.semanticPath
        set_pin_error(false)
        set_links({
          hash: arg0_res.hash,
          hashPath: arg0_res.hashPath,
          hashUrl: arg0_res.hashUrl,
          semanticPath: arg0_res.semanticPath,
          semanticUrl: arg0_res.semanticUrl,
        })
      } else {
        set_pin_error(true)
      }
      return arg0_res
    })
    pin_promise_ref.current = p
  }, [pin_current_share_url_async])

  //Pin live state immediately on mount and keep synchronised when map state changes
  useEffect(() => {
    trigger_pin_async()
    if (!subscribe_share_links_change)
      return
    return subscribe_share_links_change(() => {
      if (!get_current_share_links)
        return
      let snapshot = get_current_share_links()
      set_links(snapshot)
      set_copied(false)
      trigger_pin_async(snapshot.semanticPath)
    })
  }, [get_current_share_links, subscribe_share_links_change, trigger_pin_async])

  //Compute anchored viewport-clamped position beneath the Share button on desktop and track mobile breakpoint
  useLayoutEffect(() => {
    if (typeof window === 'undefined')
      return

    let updatePosition = () => {
      let vw = window.innerWidth || 1024
      let vh = window.innerHeight || 768
      let mobile_now = is_mobile_prop || vw < UI_BREAKPOINTS.mobile
      set_is_viewport_mobile(vw < UI_BREAKPOINTS.mobile)
      if (mobile_now)
        return

      let pop_w = Math.min(388, Math.max(260, vw - 24))
      let pop_h = popover_ref.current?.offsetHeight || 190
      let rect = anchor_ref.current?.getBoundingClientRect()

      let left = rect ? rect.left : 12
      let top = rect ? (rect.bottom + 6) : 84

      if (left + pop_w > vw - 12)
        left = Math.max(12, vw - pop_w - 12)
      if (left < 12)
        left = 12
      if (rect && (top + pop_h > vh - 12))
        top = Math.max(12, rect.top - pop_h - 6)

      set_position({
        left: Math.round(left),
        top: Math.round(top),
        width: Math.round(pop_w),
      })
    }

    updatePosition()
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)
    return () => {
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
    }
  }, [anchor_ref, is_mobile_prop, pin_error])

  //Dismiss on Escape key or click outside both popover and Share anchor button (desktop)
  useEffect(() => {
    if (typeof document === 'undefined')
      return

    let handleKeyDown = (arg0_e: KeyboardEvent) => {
      if (arg0_e.key === 'Escape')
        on_close()
    }

    let handlePointerDown = (arg0_e: MouseEvent) => {
      let target = arg0_e.target as Node | null
      if (!target)
        return
      if (popover_ref.current?.contains(target) || anchor_ref.current?.contains(target))
        return
      on_close()
    }

    document.addEventListener('keydown', handleKeyDown)
    if (!is_mobile)
      document.addEventListener('mousedown', handlePointerDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      document.removeEventListener('mousedown', handlePointerDown)
    }
  }, [anchor_ref, is_mobile, on_close])

  useEffect(() => {
    return () => {
      if (copied_timer_ref.current)
        clearTimeout(copied_timer_ref.current)
    }
  }, [])

  let displayed_url = links
    ? (mode === 'semantic' ? links.semanticUrl : links.hashUrl)
    : (typeof window !== 'undefined' ? window.location.href : '')
  let sp_dict = t.sharePanel
  let title_label = sp_dict?.title || 'Share Link'
  let hash_tab_label = sp_dict?.publicHashTab || 'Public Hash'
  let semantic_tab_label = sp_dict?.semanticTab || 'Semantic'
  let mode_desc = (mode === 'semantic')
    ? (sp_dict?.semanticDesc || 'Full parameterised schema URL (shared-only; display URL remains hashed).')
    : (sp_dict?.publicHashDesc || 'Compact default hash URL (≤64 characters) for public sharing.')
  let copy_label = sp_dict?.copy || 'Copy'
  let copied_label = sp_dict?.copied || 'Copied'
  let copy_tooltip = sp_dict?.copyTooltip || 'Copy link to clipboard'
  let close_label = sp_dict?.close || 'Close share menu'
  let pin_error_msg = sp_dict?.pinError || 'Could not save short link on server. Use the Semantic link instead.'
  let url_label = sp_dict?.urlLabel || 'Shareable URL'
  let copy_width_class = locale === 'de' ? 'w-[106px]' : (locale === 'fr' ? 'w-[100px]' : 'w-[92px]')

  let handle_copy = async () => {
    if (is_copying)
      return
    set_is_copying(true)

    try {
      let url_to_copy = displayed_url

      if (mode === 'hash') {
        if (pin_promise_ref.current) {
          let settled = await pin_promise_ref.current
          if (settled && settled.hashUrl)
            url_to_copy = settled.hashUrl
        } else if (pin_current_share_url_async && links && pinned_semantic_ref.current !== links.semanticPath) {
          let pinned = await pin_current_share_url_async()
          if (pinned.ok) {
            pinned_semantic_ref.current = pinned.semanticPath
            set_pin_error(false)
            set_links({
              hash: pinned.hash,
              hashPath: pinned.hashPath,
              hashUrl: pinned.hashUrl,
              semanticPath: pinned.semanticPath,
              semanticUrl: pinned.semanticUrl,
            })
            url_to_copy = pinned.hashUrl
          } else {
            set_pin_error(true)
          }
        }
      }

      let ok = await copyTextToClipboardAsync(url_to_copy)
      if (ok) {
        set_copied(true)
        if (copied_timer_ref.current)
          clearTimeout(copied_timer_ref.current)
        copied_timer_ref.current = setTimeout(() => {
          copied_timer_ref.current = null
          set_copied(false)
        }, 2000)
      }
    } finally {
      set_is_copying(false)
    }
  }

  let dialog_contents = (
    <>
      {/* Header */}
      <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-border">
        <span className="font-bold text-foreground text-[var(--header-font-size)] truncate min-w-0">
          {title_label}
        </span>
        <button
          type="button"
          onClick={on_close}
          className="h-[var(--ui-control-height-sm)] w-[var(--ui-control-height-sm)] inline-flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted/60 rounded-none cursor-pointer transition-colors shrink-0"
          title={close_label}
          aria-label={close_label}
        >
          <Icon name="close" className="text-current" />
        </button>
      </div>

      {/* Dual-Mode Segmented Toggle: Public Hash (Default) vs Semantic (Shared-Only) */}
      <div
        role="tablist"
        aria-label={title_label}
        className="grid grid-cols-2 gap-0.5 bg-background/80 border border-border p-0.5 rounded-none"
      >
        <button
          id="dataview-share-mode-hash"
          type="button"
          role="tab"
          aria-selected={mode === 'hash'}
          onClick={() => {
            set_mode('hash')
            set_copied(false)
          }}
          className={`h-[var(--ui-control-height-sm)] px-2 text-xs font-semibold rounded-none inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors truncate ${
            mode === 'hash'
              ? 'bg-primary text-primary-foreground'
              : 'text-muted-foreground hover:text-foreground hover:bg-muted/40'
          }`}
        >
          <Icon name="tag" className="text-current shrink-0" />
          <span className="truncate">{hash_tab_label}</span>
        </button>

        <button
          id="dataview-share-mode-semantic"
          type="button"
          role="tab"
          aria-selected={mode === 'semantic'}
          onClick={() => {
            set_mode('semantic')
            set_copied(false)
          }}
          className={`h-[var(--ui-control-height-sm)] px-2 text-xs font-semibold rounded-none inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors truncate ${
            mode === 'semantic'
              ? 'bg-primary text-primary-foreground'
              : 'text-muted-foreground hover:text-foreground hover:bg-muted/40'
          }`}
        >
          <Icon name="link" className="text-current shrink-0" />
          <span className="truncate">{semantic_tab_label}</span>
        </button>
      </div>

      {/* Mode Description */}
      <p className="text-xs text-muted-foreground leading-snug m-0">
        {mode_desc}
      </p>

      {/* Read-Only Shareable URL Field + Copy Action */}
      <div className="flex items-center gap-1.5">
        <Input
          id="dataview-share-url-input"
          ref={input_ref}
          type="text"
          readOnly
          value={displayed_url}
          aria-label={url_label}
          onFocus={(arg0_e) => arg0_e.currentTarget.select()}
          onClick={(arg0_e) => arg0_e.currentTarget.select()}
          className="flex-1 min-w-0 select-text"
        />
        <Button
          id="dataview-share-copy-btn"
          type="button"
          size="sm"
          variant={copied ? 'secondary' : 'default'}
          disabled={is_copying || !displayed_url}
          onClick={() => void handle_copy()}
          title={copy_tooltip}
          className={`${copy_width_class} shrink-0 gap-1 ${
            copied
              ? 'bg-[var(--toggled-on-colour)] text-white hover:bg-[var(--toggled-on-colour)]'
              : ''
          }`}
        >
          <Icon name={copied ? 'check' : 'content_copy'} className="text-current shrink-0" />
          <span>{copied ? copied_label : copy_label}</span>
        </Button>
      </div>

      {/* Offline / Server Registration Fallback Warning */}
      {mode === 'hash' && pin_error && (
        <div className="flex items-start gap-1.5 p-2 border border-primary/50 bg-primary/10 text-xs text-foreground leading-snug">
          <Icon name="warning" className="text-primary shrink-0 mt-0.5" />
          <span>{pin_error_msg}</span>
        </div>
      )}
    </>
  )

  let popover_element = is_mobile ? (
    <div
      id="dataview-share-url-modal-backdrop"
      onClick={on_close}
      className="fixed inset-0 z-[1200] bg-black/65 backdrop-blur-xs flex items-center justify-center p-4 font-sans"
    >
      <div
        id="dataview-share-url-popover"
        ref={popover_ref}
        role="dialog"
        aria-modal="true"
        aria-label={title_label}
        onClick={(arg0_e) => arg0_e.stopPropagation()}
        className="w-full max-w-[400px] bg-card/95 backdrop-blur-md border border-border shadow-2xl p-3 text-[var(--body-font-size)] font-sans text-card-foreground select-none rounded-none flex flex-col gap-2.5"
      >
        {dialog_contents}
      </div>
    </div>
  ) : (
    <div
      id="dataview-share-url-popover"
      ref={popover_ref}
      role="dialog"
      aria-label={title_label}
      style={{
        left: `${position.left}px`,
        position: 'fixed',
        top: `${position.top}px`,
        width: `${position.width}px`,
        zIndex: 1200,
      }}
      className="bg-card/95 backdrop-blur-md border border-border shadow-2xl p-2.5 text-[var(--body-font-size)] font-sans text-card-foreground select-none rounded-none flex flex-col gap-2.5"
    >
      {dialog_contents}
    </div>
  )

  //Return statement
  return createPortal(popover_element, document.body)
}


/**
 * Compact anchored popover (desktop) or centred modal (mobile) for copying either
 * the default Public Hash URL or the shared-only Semantic URL without modifying
 * the live browser display URL bar.
 *
 * @param {ShareUrlPopoverProps} arg0_props
 *
 * @returns {React.ReactElement | null}
 */
export let ShareUrlPopover: React.FC<ShareUrlPopoverProps> = function (arg0_props) {
  //Convert from parameters
  let is_open = Boolean(arg0_props.isOpen)

  //Guard clauses
  if (!is_open || typeof document === 'undefined')
    return null

  //Return statement
  return (
    <ShareUrlPopoverBody
      anchorRef={arg0_props.anchorRef}
      getCurrentShareLinks={arg0_props.getCurrentShareLinks}
      isMobile={arg0_props.isMobile}
      onClose={arg0_props.onClose}
      pinCurrentShareUrlAsync={arg0_props.pinCurrentShareUrlAsync}
      subscribeShareLinksChange={arg0_props.subscribeShareLinksChange}
    />
  )
}

export default ShareUrlPopover
