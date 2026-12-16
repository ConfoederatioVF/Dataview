/**
 * Mobile viewport sizing, zoom detection, and Mobile Desktop Mode viewport reset utilities.
 *
 * Prevents mobile browsers in Desktop Mode from remaining zoomed into text inputs after
 * deselection and shields `--app-height` / layout measurements from shrinking to the zoomed rectangle.
 */

import { UI_BREAKPOINTS } from './ui_layout.ts'

/**
 * Returns the physical screen DIP width for the current orientation, bounded by visualViewport when available.
 *
 * @returns {number}
 */
function getOrientedScreenDipWidth (): number {
  //Guard clauses
  if (typeof window === 'undefined')
    return 1280

  //Declare local instance variables
  let is_landscape = window.innerWidth > window.innerHeight
  let oriented_screen_w: number
  let sh = window.screen?.height || window.innerHeight
  let sw = window.screen?.width || window.innerWidth
  let vv = window.visualViewport

  //Function body
  oriented_screen_w = is_landscape ? Math.max(sw, sh) : Math.min(sw, sh)
  if (vv && vv.scale > 0.05 && vv.scale < 0.98) {
    let vv_dip_w = Math.round(vv.width*vv.scale)
    if (vv_dip_w > 200)
      oriented_screen_w = Math.min(oriented_screen_w, vv_dip_w)
  }

  //Return statement
  return oriented_screen_w
}

/**
 * Resolves the single canonical viewport `<meta>` element, pruning any duplicate tags.
 *
 * @returns {HTMLMetaElement | null}
 */
function resolveCanonicalViewportMeta (): HTMLMetaElement | null {
  //Guard clauses
  if (typeof document === 'undefined')
    return null

  //Declare local instance variables
  let all_metas = document.querySelectorAll('meta[name="viewport"]')
  let canonical_meta: HTMLMetaElement | null = null

  //Function body
  if (all_metas.length > 0) {
    canonical_meta = all_metas[0] as HTMLMetaElement
    for (let i = 1; i < all_metas.length; i++)
      all_metas[i].parentNode?.removeChild(all_metas[i])
  } else if (document.head) {
    canonical_meta = document.createElement('meta')
    canonical_meta.setAttribute('id', 'dataview-viewport-meta')
    canonical_meta.setAttribute('name', 'viewport')
    document.head.appendChild(canonical_meta)
  }

  //Return statement
  return canonical_meta
}

/**
 * Detects whether the current device exposes primary or legacy touch capability.
 *
 * @returns {boolean}
 */
function isTouchCapableDevice (): boolean {
  //Guard clauses
  if (typeof window === 'undefined')
    return false

  //Return statement
  return Boolean(
    ('ontouchstart' in window) ||
    (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0)
  )
}

/**
 * Returns the full application layout viewport dimensions, ignoring transient visualViewport shrink caused by input zoom.
 *
 * @returns {{ height: number; width: number }}
 */
export function getAppViewportSize (): { height: number; width: number } {
  //Guard clauses
  if (typeof window === 'undefined')
    return { height: 800, width: 1280 }

  //Declare local instance variables
  let vv = window.visualViewport

  //Function body
  if (vv && !isViewportZoomed()) {
    return {
      height: Math.round(vv.height),
      width: Math.round(vv.width),
    }
  }

  //Return statement
  return {
    height: Math.round(window.innerHeight),
    width: Math.round(window.innerWidth),
  }
}

/**
 * Returns the CSS-pixel multiplier to preserve consistent physical touch-target radii across standard Mobile Mode and Mobile Desktop Mode.
 *
 * @returns {number}
 */
export function getTouchCssPixelScale (): number {
  //Guard clauses
  if (typeof window === 'undefined')
    return 1
  if (!isMobileDesktopMode())
    return 1

  //Declare local instance variables
  let dip_w = Math.max(240, getOrientedScreenDipWidth())
  let layout_w = Math.max(window.innerWidth, dip_w)

  //Return statement
  return Math.max(1, Math.min(2, layout_w/dip_w))
}

/**
 * Installs global focus, blur, and tap-outside listeners that zoom back to the full viewport
 * in Mobile Desktop Mode (and standard mobile browsers) when a text input is deselected.
 *
 * @returns {() => void} Cleanup callback to remove all listeners and pending timers.
 */
export function installMobileDesktopViewportReset (): () => void {
  //Guard clauses
  if (typeof window === 'undefined' || typeof document === 'undefined')
    return () => {}

  //Declare local instance variables
  let baseline_dip_width = getOrientedScreenDipWidth()
  let baseline_layout_width = window.innerWidth
  let initial_meta = resolveCanonicalViewportMeta()
  let initial_meta_content = initial_meta?.getAttribute('content') || 'width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no'
  let had_text_focus = false
  let reset_timers: Array<ReturnType<typeof setTimeout>> = []

  //Function body
  let clearResetTimers = () => {
    for (let i = 0; i < reset_timers.length; i++)
      clearTimeout(reset_timers[i])
    reset_timers = []
  }

  let syncAppHeight = () => {
    let vp_size = getAppViewportSize()
    document.documentElement.style.setProperty('--app-height', `${vp_size.height}px`)
  }

  let captureBaselineIfUnzoomed = () => {
    if (!isTextInputElement(document.activeElement) && !isViewportZoomed()) {
      baseline_layout_width = Math.max(window.innerWidth, 320)
      baseline_dip_width = getOrientedScreenDipWidth()
    }
    syncAppHeight()
  }

  let applyViewportZoomReset = (arg0_force: boolean) => {
    //Convert from parameters
    let force = arg0_force

    //Guard clauses
    if (!isTouchCapableDevice())
      return

    //Declare local instance variables
    let desktop_mode = isMobileDesktopMode()
    let has_offset = false
    let meta_el = resolveCanonicalViewportMeta()
    let vv = window.visualViewport

    //Function body
    if (vv)
      has_offset = Math.abs(vv.offsetLeft) > 2 || Math.abs(vv.offsetTop) > 2
    if (!force && !isViewportZoomed() && !has_offset) {
      syncAppHeight()
      return
    }

    window.scrollTo(0, 0)
    document.documentElement.scrollTop = 0
    document.documentElement.scrollLeft = 0
    if (document.body) {
      document.body.scrollTop = 0
      document.body.scrollLeft = 0
    }

    if (meta_el) {
      if (desktop_mode) {
        let layout_w = Math.max(Math.round(baseline_layout_width || window.innerWidth), UI_BREAKPOINTS.mobile)
        let dip_w = Math.max(240, Math.min(layout_w, baseline_dip_width || getOrientedScreenDipWidth()))
        let raw_fit = dip_w/layout_w
        let fit_scale = Math.max(0.1, Math.min(1, Number(raw_fit.toFixed(4))))
        let nudge_scale = Math.max(0.1, Math.min(1, Number((fit_scale + 0.0001).toFixed(4))))
        let locked_content = `width=${layout_w}, initial-scale=${fit_scale}, minimum-scale=${fit_scale}, maximum-scale=${fit_scale}, user-scalable=no`
        let relaxed_content = `width=${layout_w}, initial-scale=${fit_scale}, minimum-scale=${fit_scale}, maximum-scale=5.0`

        if (meta_el.getAttribute('content') === locked_content) {
          meta_el.setAttribute('content', `width=${layout_w}, initial-scale=${nudge_scale}, maximum-scale=${nudge_scale}`)
          void document.documentElement.offsetHeight
        }
        meta_el.setAttribute('content', locked_content)
        void document.documentElement.offsetHeight

        let relax_timer = setTimeout(() => {
          if (isTextInputElement(document.activeElement))
            return
          let live_meta = resolveCanonicalViewportMeta()
          if (live_meta)
            live_meta.setAttribute('content', relaxed_content)
          window.scrollTo(0, 0)
          syncAppHeight()
          window.dispatchEvent(new Event('resize'))
        }, 120)
        reset_timers.push(relax_timer)
      } else {
        let mobile_locked = 'width=device-width, initial-scale=1.0, minimum-scale=1.0, maximum-scale=1.0, user-scalable=no'
        if (meta_el.getAttribute('content') === mobile_locked) {
          meta_el.setAttribute('content', 'width=device-width, initial-scale=1.0001, maximum-scale=1.0001')
          void document.documentElement.offsetHeight
        }
        meta_el.setAttribute('content', mobile_locked)
        void document.documentElement.offsetHeight

        let restore_timer = setTimeout(() => {
          if (isTextInputElement(document.activeElement))
            return
          let live_meta = resolveCanonicalViewportMeta()
          if (live_meta)
            live_meta.setAttribute('content', initial_meta_content)
          window.scrollTo(0, 0)
          syncAppHeight()
          window.dispatchEvent(new Event('resize'))
        }, 120)
        reset_timers.push(restore_timer)
      }
    }

    syncAppHeight()
    window.dispatchEvent(new Event('resize'))
  }

  let onFocusIn = (arg0_e: FocusEvent) => {
    if (isTextInputElement(arg0_e.target)) {
      had_text_focus = true
      clearResetTimers()
    }
  }

  let onFocusOut = (arg0_e: FocusEvent) => {
    if (!isTextInputElement(arg0_e.target) && !had_text_focus)
      return

    clearResetTimers()

    let t_fast = setTimeout(() => {
      if (isTextInputElement(document.activeElement))
        return
      had_text_focus = false
      applyViewportZoomReset(isMobileDesktopMode())
    }, 60)

    let t_mid = setTimeout(() => {
      if (isTextInputElement(document.activeElement))
        return
      let vv = window.visualViewport
      let has_offset = Boolean(vv && (Math.abs(vv.offsetLeft) > 2 || Math.abs(vv.offsetTop) > 2))
      if (isViewportZoomed() || has_offset)
        applyViewportZoomReset(true)
    }, 260)

    let t_late = setTimeout(() => {
      if (isTextInputElement(document.activeElement))
        return
      let vv = window.visualViewport
      let has_offset = Boolean(vv && (Math.abs(vv.offsetLeft) > 2 || Math.abs(vv.offsetTop) > 2))
      if (isViewportZoomed() || has_offset)
        applyViewportZoomReset(true)
      syncAppHeight()
    }, 480)

    reset_timers.push(t_fast, t_mid, t_late)
  }

  let onPointerDown = (arg0_e: PointerEvent) => {
    if (!isTouchCapableDevice() || !isTextInputElement(document.activeElement))
      return

    let active_el = document.activeElement as HTMLElement
    let target = arg0_e.target as HTMLElement | null
    if (!target || target === active_el || active_el.contains(target))
      return
    if (target.closest('input, textarea, select, [contenteditable="true"], label'))
      return

    active_el.blur()
  }

  let onOrientationChange = () => {
    let orient_timer = setTimeout(() => {
      captureBaselineIfUnzoomed()
      applyViewportZoomReset(false)
    }, 200)
    reset_timers.push(orient_timer)
  }

  document.addEventListener('focusin', onFocusIn, true)
  document.addEventListener('focusout', onFocusOut, true)
  document.addEventListener('pointerdown', onPointerDown, true)
  window.addEventListener('orientationchange', onOrientationChange)
  if (window.visualViewport)
    window.visualViewport.addEventListener('resize', captureBaselineIfUnzoomed)

  //Return statement
  return () => {
    clearResetTimers()
    document.removeEventListener('focusin', onFocusIn, true)
    document.removeEventListener('focusout', onFocusOut, true)
    document.removeEventListener('pointerdown', onPointerDown, true)
    window.removeEventListener('orientationchange', onOrientationChange)
    if (window.visualViewport)
      window.visualViewport.removeEventListener('resize', captureBaselineIfUnzoomed)
  }
}

/**
 * Detects whether a mobile touch browser is running in Desktop Mode ("Request Desktop Site").
 *
 * @returns {boolean}
 */
export function isMobileDesktopMode (): boolean {
  //Guard clauses
  if (typeof window === 'undefined')
    return false

  //Declare local instance variables
  let coarse_pointer = Boolean(window.matchMedia?.('(pointer: coarse)')?.matches)
  let has_touch = isTouchCapableDevice()
  let is_desktop_layout = window.innerWidth >= UI_BREAKPOINTS.mobile
  let layout_wider_than_screen: boolean
  let min_screen = Math.min(window.screen?.width || window.innerWidth, window.screen?.height || window.innerHeight)
  let no_hover = Boolean(window.matchMedia?.('(hover: none)')?.matches)
  let small_physical_screen = min_screen > 0 && min_screen < UI_BREAKPOINTS.mobile

  //Guard clauses
  if (!has_touch)
    return false

  //Function body
  layout_wider_than_screen = window.innerWidth > min_screen*1.15

  //Return statement
  return Boolean(
    is_desktop_layout &&
    (coarse_pointer || no_hover || (small_physical_screen && layout_wider_than_screen))
  )
}

/**
 * Determines whether an event target or active element is a text-entry control that triggers mobile input zoom.
 *
 * @param {EventTarget | null} arg0_target
 *
 * @returns {boolean}
 */
export function isTextInputElement (arg0_target: EventTarget | null): boolean {
  //Convert from parameters
  let target = arg0_target

  //Guard clauses
  if (!(target instanceof HTMLElement))
    return false
  if (target.tagName === 'TEXTAREA' || target.isContentEditable)
    return true
  if (target.tagName !== 'INPUT')
    return false

  //Declare local instance variables
  let input_type = ((target as HTMLInputElement).type || 'text').toLowerCase()
  let non_text_types = ['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit']

  //Return statement
  return !non_text_types.includes(input_type)
}

/**
 * Detects whether the browser visual viewport is currently pinch/input zoomed inside a wider layout viewport.
 *
 * @returns {boolean}
 */
export function isViewportZoomed (): boolean {
  //Guard clauses
  if (typeof window === 'undefined' || !window.visualViewport)
    return false

  //Declare local instance variables
  let inner_w = window.innerWidth
  let vv = window.visualViewport

  //Guard clauses
  if (vv.width <= 0 || inner_w <= 0)
    return false

  //Return statement
  return vv.width < inner_w - 4
}
