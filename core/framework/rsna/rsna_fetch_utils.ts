/**
 * Resilient JSON fetch helper with stall timeout and bounded automatic retry for rSNA endpoints.
 *
 * @module core/framework/rsna/rsna_fetch_utils
 */

let RSNA_FETCH_TIMEOUT_MS = 35000


/**
 * Fetches JSON from an rSNA endpoint with a stall timeout and bounded automatic retry on transient errors.
 *
 * @param {string} arg0_url
 * @param {AbortSignal} [arg1_signal]
 * @param {number} [arg2_max_attempts=2]
 *
 * @returns {Promise<any | null>}
 */
export async function fetchRsnaJsonResilientAsync (
  arg0_url: string,
  arg1_signal?: AbortSignal,
  arg2_max_attempts: number = 2
): Promise<any | null> {
  //Convert from parameters
  let max_attempts = Math.max(1, arg2_max_attempts)
  let signal = arg1_signal
  let url = arg0_url

  //Function body
  for (let attempt = 0; attempt < max_attempts; attempt++) {
    if (signal?.aborted)
      return null
    let ctrl = new AbortController()
    let on_abort = () => {
      try {
        ctrl.abort(signal?.reason)
      } catch {}
    }
    if (signal)
      signal.addEventListener('abort', on_abort, { once: true })
    let timer = setTimeout(() => {
      try {
        ctrl.abort(new DOMException('rSNA fetch timeout', 'TimeoutError'))
      } catch {}
    }, RSNA_FETCH_TIMEOUT_MS)

    try {
      let resp = await fetch(url, { signal: ctrl.signal })
      if (resp.ok)
        return await resp.json()
      if (resp.status === 404 || resp.status === 400)
        return null
    } catch (arg0_err: any) {
      if (signal?.aborted)
        return null
      if (attempt === max_attempts - 1 && arg0_err?.name !== 'AbortError')
        console.warn(`[rSNA] Failed to fetch ${url}:`, arg0_err)
    } finally {
      clearTimeout(timer)
      if (signal)
        signal.removeEventListener('abort', on_abort)
    }

    if (attempt < max_attempts - 1 && !signal?.aborted)
      await new Promise<void>((arg0_r) => setTimeout(arg0_r, 1200*(attempt + 1)))
  }

  //Return statement
  return null
}
