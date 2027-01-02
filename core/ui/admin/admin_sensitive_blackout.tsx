/**
 * Inline blackout bar components for hiding sensitive PII (e-mails, IPs, sessions)
 * across the Administration Panel without leaving the underlying text in the DOM.
 *
 * @module core/ui/admin/admin_sensitive_blackout
 */

import React from 'react'
import { splitSensitiveTextSegments } from './admin_blackout_utils'

export interface SensitiveBlackoutProps {
  active: boolean
  children: React.ReactNode
  className?: string
  kind?: 'email' | 'ip' | 'session' | 'text'
  label?: string
}

export interface SensitiveTextProps {
  active: boolean
  label?: string
  text: string
}


/**
 * Replaces sensitive child content with a solid black redaction bar when blackout mode is enabled.
 *
 * @param {SensitiveBlackoutProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let SensitiveBlackout: React.FC<SensitiveBlackoutProps> = function (arg0_props) {
  //Convert from parameters
  let active = Boolean(arg0_props.active)
  let children = arg0_props.children
  let class_name = arg0_props.className || ''
  let kind = arg0_props.kind || 'text'
  let label = arg0_props.label || 'Redacted'

  //Guard clauses
  if (!active)
    return <>{children}</>

  //Declare local instance variables
  let placeholder_blocks = '██████████'
  let width_class = 'min-w-[10ch]'

  //Function body
  if (kind === 'email') {
    placeholder_blocks = '██████████████'
    width_class = 'min-w-[14ch]'
  } else if (kind === 'ip') {
    placeholder_blocks = '███████████'
    width_class = 'min-w-[11ch]'
  } else if (kind === 'session') {
    placeholder_blocks = '████████'
    width_class = 'min-w-[8ch]'
  }

  //Return statement
  return (
    <span
      data-admin-blacked-out={kind}
      aria-label={label}
      title={label}
      style={{
        backgroundColor: '#000000',
        color: 'transparent',
      }}
      className={`inline-block align-middle border border-border px-1.5 leading-tight select-none pointer-events-none ${width_class} ${class_name}`}
    >
      {placeholder_blocks}
    </span>
  )
}


/**
 * Renders free-form text while replacing embedded e-mails, IP/CIDR strings, and session tokens
 * with solid blackout bars when blackout mode is active.
 *
 * @param {SensitiveTextProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let SensitiveText: React.FC<SensitiveTextProps> = function (arg0_props) {
  //Convert from parameters
  let active = Boolean(arg0_props.active)
  let label = arg0_props.label || 'Redacted'
  let text = arg0_props.text

  //Guard clauses
  if (!active || !text)
    return <>{text}</>

  //Declare local instance variables
  let segments = splitSensitiveTextSegments(text)

  //Return statement
  return (
    <>
      {segments.map((arg0_seg, arg1_idx) => {
        if (!arg0_seg.redacted)
          return <React.Fragment key={arg1_idx}>{arg0_seg.value}</React.Fragment>
        let kind: 'email' | 'ip' | 'session' = arg0_seg.value.includes('@')
          ? 'email'
          : (arg0_seg.value.includes('.') || arg0_seg.value.includes(':') ? 'ip' : 'session')
        return (
          <SensitiveBlackout key={arg1_idx} active={true} kind={kind} label={label}>
            {null}
          </SensitiveBlackout>
        )
      })}
    </>
  )
}
