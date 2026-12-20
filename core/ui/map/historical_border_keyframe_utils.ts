/**
 * Keyframe descriptor resolution and hydration merging utilities for historical border popups.
 *
 * @module core/ui/map/historical_border_keyframe_utils
 */

/**
 * Checks whether a historical border keyframe represents an unrecorded, hidden, or dissolved state.
 *
 * @param {any} arg0_kf
 *
 * @returns {boolean}
 */
export function isUnrecordedKeyframe (arg0_kf: any): boolean {
  //Convert from parameters
  let kf = arg0_kf

  //Guard clauses
  if (!kf)
    return false

  //Declare local instance variables
  let lower_label = String(kf.label || '').toLowerCase()

  //Return statement
  return Boolean(
    kf.hasGeometry === false ||
    kf.properties?.hidden === true ||
    lower_label.includes('unrecorded') ||
    lower_label.includes('hidden') ||
    lower_label.includes('dissolved') ||
    lower_label.includes('deleted')
  )
}


/**
 * Merges semantic labels and calendar fields from `keyframes_summary` onto hydrated `keyframes`.
 *
 * @param {any[] | undefined} arg0_keyframes
 * @param {any[] | undefined} arg1_summary
 *
 * @returns {any[]}
 */
export function mergeHydratedKeyframes (
  arg0_keyframes?: any[],
  arg1_summary?: any[]
): any[] {
  //Convert from parameters
  let keyframes = arg0_keyframes
  let summary = arg1_summary

  //Guard clauses
  if (!Array.isArray(keyframes) || keyframes.length === 0)
    return Array.isArray(summary) ? summary : []
  if (!Array.isArray(summary) || summary.length === 0)
    return keyframes

  //Declare local instance variables
  let merged: any[] = []
  let summary_by_ts = new Map<number, any>()

  //Function body
  for (let i = 0; i < summary.length; i++) {
    if (summary[i]?.timestamp !== undefined)
      summary_by_ts.set(Number(summary[i].timestamp), summary[i])
  }

  for (let i = 0; i < keyframes.length; i++) {
    let kf = keyframes[i]
    if (!kf)
      continue
    let match = (summary[i] && summary[i].timestamp === kf.timestamp)
      ? summary[i]
      : (kf.timestamp !== undefined ? summary_by_ts.get(Number(kf.timestamp)) : undefined)
    if (!match) {
      merged.push(kf)
      continue
    }
    merged.push({
      ...kf,
      day: kf.day !== undefined ? kf.day : match.day,
      label: kf.label || match.label,
      month: kf.month !== undefined ? kf.month : match.month,
    })
  }

  //Return statement
  return merged
}


/**
 * Resolves and localises a semantic descriptor for a historical border keyframe row,
 * avoiding redundant date repetition if a legacy cached record stored the formatted date as its label.
 *
 * @param {any} arg0_kf
 * @param {string} arg1_date_str
 * @param {number} arg2_index
 * @param {any} arg3_hb_dict
 * @param {(arg0_tpl: string, ...arg1_args: any[]) => string} arg4_format
 *
 * @returns {string}
 */
export function resolveKeyframeDescriptor (
  arg0_kf: any,
  arg1_date_str: string,
  arg2_index: number,
  arg3_hb_dict: any,
  arg4_format: (arg0_tpl: string, ...arg1_args: any[]) => string
): string {
  //Convert from parameters
  let date_str = String(arg1_date_str || '').trim()
  let format = arg4_format
  let hb = arg3_hb_dict || {}
  let index = arg2_index
  let kf = arg0_kf

  //Declare local instance variables
  let lower_label: string
  let raw_label = String(kf?.label || '').trim()

  //Guard clauses
  if (!raw_label || raw_label === date_str) {
    if (isUnrecordedKeyframe(kf))
      return hb.boundaryUnrecorded || 'Boundary unrecorded/hidden'
    return index === 0
      ? (hb.recordedKeyframe || 'Recorded keyframe')
      : (hb.boundaryUpdated || 'Boundary updated')
  }

  //Function body
  lower_label = raw_label.toLowerCase()
  if (lower_label === 'recorded keyframe')
    return hb.recordedKeyframe || 'Recorded keyframe'
  if (lower_label === 'boundary updated')
    return hb.boundaryUpdated || 'Boundary updated'
  if (lower_label === 'boundary unrecorded/hidden' || lower_label === 'boundary unrecorded / hidden')
    return hb.boundaryUnrecorded || 'Boundary unrecorded/hidden'
  if (lower_label === 'sovereignty updated')
    return hb.sovereigntyUpdated || 'Sovereignty updated'
  if (raw_label.startsWith('Renamed to '))
    return format(hb.renamedTo || 'Renamed to £1£', raw_label.slice('Renamed to '.length))
  if (raw_label.startsWith('Transferred to '))
    return format(hb.transferredTo || 'Transferred to £1£', raw_label.slice('Transferred to '.length))

  //Return statement
  return raw_label
}
