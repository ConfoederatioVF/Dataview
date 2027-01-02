/**
 * Localised message resolution and GMT+0 date formatting helpers for Dataview Account UI.
 *
 * @module core/ui/account/account_messages
 */

import type { AuthCapabilities } from '@framework/auth/auth_types'
import type { LocalisationConfig, SupportedLocale } from '@localisation'


/**
 * Formats an epoch timestamp (ms) into a concise GMT+0 calendar date string.
 *
 * @param {number} arg0_epoch_ms
 * @param {SupportedLocale} arg1_locale
 *
 * @returns {string}
 */
export function formatAccountDateGmt (
  arg0_epoch_ms: number,
  arg1_locale: SupportedLocale
): string {
  //Convert from parameters
  let epoch_ms = arg0_epoch_ms
  let locale = arg1_locale

  //Guard clauses
  if (!Number.isFinite(epoch_ms) || epoch_ms <= 0)
    return '-'

  //Function body
  try {
    let intl_locale = (locale === 'fr') ? 'fr-FR' : ((locale === 'de') ? 'de-DE' : 'en-GB')
    let formatted = new Intl.DateTimeFormat(intl_locale, {
      day: 'numeric',
      month: 'short',
      timeZone: 'UTC',
      year: 'numeric',
    }).format(new Date(epoch_ms))
    return `${formatted} (GMT+0)`
  } catch {
    return new Date(epoch_ms).toISOString().slice(0, 10)
  }
}


/**
 * Resolves a localised label for an authentication error or notice code.
 *
 * @param {string} arg0_code
 * @param {LocalisationConfig} arg1_t
 * @param {(arg0_template: string, ...arg1_args: any[]) => string} arg2_format_string
 * @param {AuthCapabilities} arg3_capabilities
 * @param {string} [arg4_fallback]
 *
 * @returns {string}
 */
export function resolveAuthMessage (
  arg0_code: string,
  arg1_t: LocalisationConfig,
  arg2_format_string: (arg0_template: string, ...arg1_args: any[]) => string,
  arg3_capabilities: AuthCapabilities,
  arg4_fallback?: string
): string {
  //Convert from parameters
  let capabilities = arg3_capabilities
  let code = String(arg0_code || '').trim()
  let fallback = arg4_fallback || ''
  let format_string = arg2_format_string
  let t = arg1_t

  //Declare local instance variables
  let acc = t.account
  let errs = acc?.errors

  //Guard clauses
  if (!acc)
    return fallback || code

  //Function body
  //Success / informational banner codes
  if (code === 'email_verified')
    return acc.emailVerifiedSuccess
  if (code === 'email_changed')
    return acc.emailChangedSuccess
  if (code === 'google_registered')
    return acc.googleRegisteredSuccess
  if (code === 'google_signed_in')
    return acc.googleSignedInSuccess
  if (code === 'google_linked')
    return acc.googleLinkedSuccess
  if (code === 'google_unlinked')
    return acc.googleUnlinkedSuccess
  if (code === 'signed_out')
    return acc.signedOutNotice
  if (code === 'account_deleted')
    return acc.deleteSuccess
  if (code === 'password_reset')
    return acc.passwordResetSuccess

  //Error codes (from API or OAuth redirect)
  if (errs) {
    if (code === 'AVATAR_TOO_LARGE') {
      let max_kb = Math.round((capabilities.avatar_max_bytes || 524288)/1024)
      return errs.avatarTooLarge
        ? format_string(errs.avatarTooLarge, max_kb)
        : `Profile picture must be at most ${max_kb} kB.`
    }
    if (code === 'INVALID_AVATAR_IMAGE')
      return errs.invalidAvatarImage || 'Please select a valid PNG, JPEG, or WebP image.'
    if (code === 'EMAIL_TAKEN')
      return errs.emailTaken
    if (code === 'INVALID_EMAIL')
      return errs.invalidEmail
    if (code === 'INVALID_CREDENTIALS')
      return errs.invalidCredentials
    if (code === 'INVALID_PASSWORD')
      return errs.invalidPassword
    if (code === 'INVALID_PASSWORD_LENGTH')
      return format_string(errs.invalidPasswordLength, capabilities.min_password_length)
    if (code === 'INVALID_VERIFICATION_CODE')
      return errs.invalidVerificationCode
    if (code === 'VERIFICATION_EXPIRED')
      return errs.verificationExpired
    if (code === 'TOO_MANY_ATTEMPTS')
      return errs.tooManyAttempts
    if (code === 'RATE_LIMITED')
      return errs.rateLimited
    if (code === 'PASSWORD_REQUIRED_TO_UNLINK')
      return errs.passwordRequiredToUnlink
    if (code === 'EMAIL_CONFIRM_MISMATCH')
      return errs.emailConfirmMismatch
    if (code === 'UNAUTHENTICATED' || code === 'auth_required')
      return errs.authRequired
    if (code === 'ACCOUNT_SUSPENDED' || code === 'account_suspended')
      return errs.accountSuspended || 'This account has been suspended by an administrator.'
    if (code === 'IP_BANNED')
      return errs.ipBanned || 'Access from this IP address has been restricted.'
    if (code === 'IP_DELISTED' || code === 'ip_delisted')
      return errs.ipDelisted || 'Account registration is currently restricted from this network.'
    if (code === 'google_not_configured')
      return errs.googleNotConfigured
    if (code === 'google_cancelled')
      return errs.googleCancelled
    if (code === 'google_state_invalid' || code === 'google_state_expired')
      return errs.googleStateInvalid
    if (code === 'google_email_unverified')
      return errs.googleEmailUnverified
    if (code === 'google_already_linked')
      return errs.googleAlreadyLinked
    if (code.startsWith('google_'))
      return errs.googleFailed
  }

  //Return statement
  return fallback || code
}


/**
 * Resolves the localised `Role: ...` display string for a Dataview role identifier,
 * supporting both built-in roles and custom/renamed roles from the live role map.
 *
 * @param {string} arg0_role
 * @param {LocalisationConfig} arg1_t
 * @param {Record<string, { is_customised?: boolean; name?: string }>} [arg2_roles_map]
 *
 * @returns {string}
 */
export function resolveRoleDisplayLabel (
  arg0_role: string,
  arg1_t: LocalisationConfig,
  arg2_roles_map?: Record<string, { is_customised?: boolean; name?: string }>
): string {
  //Convert from parameters
  let role = String(arg0_role || 'default').trim().toLowerCase()
  let roles_map = arg2_roles_map
  let t = arg1_t

  //Declare local instance variables
  let roles = t.sidebar?.toolbar?.roles
  let role_prefix = (roles?.member && roles.member.includes(':'))
    ? `${roles.member.split(':')[0]}:`
    : 'Role:'
  let custom_def = roles_map?.[role]

  //Function body
  if (custom_def && custom_def.name && (custom_def.is_customised || !['default', 'member', 'owner'].includes(role)))
    return `${role_prefix} ${custom_def.name}`

  if (role === 'owner')
    return roles?.owner || 'Role: Owner'
  if (role === 'member')
    return roles?.member || 'Role: Member'
  if (role === 'default')
    return roles?.default || 'Role: Guest'

  let formatted_slug = role
    .split(/[-_]+/)
    .filter(Boolean)
    .map((arg0_w) => `${arg0_w.slice(0, 1).toUpperCase()}${arg0_w.slice(1)}`)
    .join(' ')

  //Return statement
  return formatted_slug ? `${role_prefix} ${formatted_slug}` : (roles?.default || 'Role: Guest')
}


/**
 * Resolves the bare role name without a `Role:` prefix (e.g. `'Guest'`, `'Member'`, or a
 * custom/renamed role's display name) for inline prose messages.
 *
 * @param {string} arg0_role
 * @param {LocalisationConfig} arg1_t
 * @param {string} [arg2_live_role_name]
 *
 * @returns {string}
 */
export function resolveRoleBareName (
  arg0_role: string,
  arg1_t: LocalisationConfig,
  arg2_live_role_name?: string
): string {
  //Convert from parameters
  let live_name = String(arg2_live_role_name || '').trim()
  let role = String(arg0_role || 'default').trim().toLowerCase()
  let t = arg1_t

  //Declare local instance variables
  let builtin_default_names: Record<string, string> = {
    default: 'Guest',
    member: 'Member',
    owner: 'Owner',
  }
  let is_builtin_unrenamed = Boolean(
    builtin_default_names[role] &&
    (!live_name || live_name.toLowerCase() === builtin_default_names[role].toLowerCase())
  )

  //Function body
  if (live_name && !is_builtin_unrenamed)
    return live_name

  let prefixed = resolveRoleDisplayLabel(role, t)
  let colon_idx = prefixed.indexOf(':')

  //Return statement
  return (colon_idx >= 0) ? prefixed.slice(colon_idx + 1).trim() : prefixed.trim()
}
