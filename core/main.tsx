import { createRoot } from 'react-dom/client'
import { STADESTER_CONFIG } from '@common'
import '@framework/config/common_defines_client'
import '@framework/config/url_ids_client'
import { AuthProvider } from '@framework/auth/use_auth'
import { LocalisationProvider } from '@localisation'
import './index.css'
import App from './ui/app.tsx'

// Prevent heavy serialization wrappers from hijacking high-frequency console.timeStamp calls
if (typeof console !== 'undefined' && typeof console.timeStamp === 'function') {
  let native_time_stamp = console.timeStamp.bind(console)
  console.timeStamp = function () {
    try {
      native_time_stamp.apply(console, arguments as any)
    } catch {
      // Ignore
    }
  }
}

// Normalise CanvasRenderingContext2D.prototype.measureText for Firefox only.
// In Firefox, actualBoundingBoxLeft is returned as a positive offset left from the baseline.
// deck.gl FontAtlasManager calculates glyph width as Math.ceil(metrics.actualBoundingBoxRight - metrics.actualBoundingBoxLeft),
// which produces negative or near-zero widths in Firefox, blowing up text background billboard bounds.
if (
  typeof window !== 'undefined' &&
  typeof navigator !== 'undefined' &&
  /firefox/i.test(navigator.userAgent || '') &&
  window.CanvasRenderingContext2D
) {
  let native_measure_text = CanvasRenderingContext2D.prototype.measureText
  CanvasRenderingContext2D.prototype.measureText = function (arg0_text: string) {
    let metrics = native_measure_text.call(this, arg0_text)
    if (metrics && typeof metrics.actualBoundingBoxLeft === 'number' && metrics.actualBoundingBoxLeft > 0) {
      let measured_width = metrics.width || 0
      return new Proxy(metrics, {
        get (arg0_target, arg1_prop) {
          if (arg1_prop === 'actualBoundingBoxLeft')
            return 0
          if (arg1_prop === 'actualBoundingBoxRight')
            return measured_width
          return (arg0_target as any)[arg1_prop]
        },
      })
    }
    return metrics
  }
}

/**
 * Awaits the early-boot `/api/layers` and critical self-hosted WOFF2 font promises (bounded by a tight timeout)
 * before dismissing the boot splash so frame 1 renders with zero CLS bounceback and zero icon fallback text.
 *
 * @returns {Promise<void>}
 */
async function waitForInitialBootReadinessAsync (): Promise<void> {
  //Guard clauses
  if (typeof window === 'undefined')
    return

  //Declare local instance variables
  let boot_tasks: Promise<any>[] = []
  let win_any = window as any

  //Function body
  if (win_any.__DATAVIEW_LAYERS_PROMISE__ && !win_any.__DATAVIEW_INITIAL_LAYERS__)
    boot_tasks.push(Promise.resolve(win_any.__DATAVIEW_LAYERS_PROMISE__).catch(() => null))
  if (win_any.__DATAVIEW_FONTS_PROMISE__)
    boot_tasks.push(Promise.resolve(win_any.__DATAVIEW_FONTS_PROMISE__).catch(() => null))

  if (boot_tasks.length === 0)
    return

  await Promise.race([
    Promise.all(boot_tasks),
    new Promise<void>((arg0_resolve) => setTimeout(arg0_resolve, 350)),
  ])

  let preloaded = win_any.__DATAVIEW_INITIAL_LAYERS__
  if (preloaded && typeof preloaded === 'object' && Object.keys(preloaded).length > 0) {
    win_any.__layersLoaded = true
    let pre_stad = preloaded.stadester || (Object.values(preloaded) as any[]).find((arg0_l) => String(arg0_l?.id || '').includes('stadester'))
    if (pre_stad)
      STADESTER_CONFIG.stadester = pre_stad
  }
}

/**
 * Initialises and renders the root React application tree.
 */
{
  let root_element = document.getElementById('root')
  if (root_element) {
    void waitForInitialBootReadinessAsync().then(() => {
      let root = createRoot(root_element!)
      root.render(
        <LocalisationProvider>
          <AuthProvider>
            <App />
          </AuthProvider>
        </LocalisationProvider>
      )
    })
  }
}
