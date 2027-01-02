/**
 * Shared sensitive-detail blackout helpers for the Dataview Administration Panel.
 *
 * Strips or tokenises e-mail addresses, IPv4/IPv6/CIDR patterns, and session/ticket
 * identifiers so screenshots or livestreams never expose user PII or active sessions.
 *
 * @module core/ui/admin/admin_blackout_utils
 */

export interface RedactedTextSegment {
  redacted: boolean
  value: string
}

let BLACKOUT_STORAGE_KEY = 'dataview_admin_blackout_sensitive'
let SENSITIVE_TOKEN_REGEX = /([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|(?:\d{1,3}\.){3}\d{1,3}(?:\/\d{1,2})?|(?:[0-9a-fA-F]{1,4}:){2,7}[0-9a-fA-F]{0,4}(?:\/\d{1,3})?|::1(?:\/\d{1,3})?|\b[0-9a-f]{10,64}\b)/gi


/**
 * Reads the initial blackout preference from `sessionStorage` (defaults to `false`).
 *
 * @returns {boolean}
 */
export function readInitialBlackoutPreference (): boolean {
  //Guard clauses
  if (typeof window === 'undefined')
    return false

  //Function body
  try {
    return window.sessionStorage.getItem(BLACKOUT_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}


/**
 * Replaces sensitive e-mail, IP/CIDR, and hex session/ticket tokens inside plain strings.
 *
 * @param {string} arg0_text
 * @param {boolean} arg1_enabled
 *
 * @returns {string}
 */
export function redactSensitiveText (arg0_text: string, arg1_enabled: boolean): string {
  //Convert from parameters
  let enabled = arg1_enabled
  let text = String(arg0_text || '')

  //Guard clauses
  if (!enabled || !text)
    return text

  //Return statement
  return text.replace(SENSITIVE_TOKEN_REGEX, '████████')
}


/**
 * Persists the blackout preference in `sessionStorage` for the active browser tab.
 *
 * @param {boolean} arg0_enabled
 *
 * @returns {void}
 */
export function saveBlackoutPreference (arg0_enabled: boolean): void {
  //Convert from parameters
  let enabled = Boolean(arg0_enabled)

  //Guard clauses
  if (typeof window === 'undefined')
    return

  //Function body
  try {
    window.sessionStorage.setItem(BLACKOUT_STORAGE_KEY, enabled ? '1' : '0')
  } catch {}
}


/**
 * Splits a free-form string into plain text and sensitive token segments for inline blackout bars.
 *
 * @param {string} arg0_text
 *
 * @returns {RedactedTextSegment[]}
 */
export function splitSensitiveTextSegments (arg0_text: string): RedactedTextSegment[] {
  //Convert from parameters
  let text = String(arg0_text || '')

  //Guard clauses
  if (!text)
    return []

  //Declare local instance variables
  let last_index = 0
  let match: RegExpExecArray | null
  let regex = new RegExp(SENSITIVE_TOKEN_REGEX.source, 'gi')
  let segments: RedactedTextSegment[] = []

  //Function body
  match = regex.exec(text)
  for (; match !== null; match = regex.exec(text)) {
    if (match.index > last_index)
      segments.push({ redacted: false, value: text.slice(last_index, match.index) })
    segments.push({ redacted: true, value: match[0] })
    last_index = match.index + match[0].length
  }

  if (last_index < text.length)
    segments.push({ redacted: false, value: text.slice(last_index) })

  //Return statement
  return segments
}
