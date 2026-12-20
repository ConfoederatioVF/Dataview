/**
 * Uniform Dataview borderless rectangular ON/OFF toggle button matching Mapmodes styling.
 * Uses solid red (`bg-primary`) when ON and flat borderless background when OFF (no stroke outline).
 * Not intended for green `Enabled`/`Disabled` toggles.
 *
 * @module core/ui/components/on_off_toggle
 */

import React from 'react'
import { useLocalisation } from '@localisation'

export interface OnOffToggleProps {
  ariaLabel?: string
  checked: boolean
  className?: string
  compact?: boolean
  dataTestAttr?: string
  id?: string
  offLabel?: string
  onLabel?: string
  onToggle: (arg0_next: boolean) => void
  title?: string
}


/**
 * Renders a unified, borderless rectangular ON/OFF toggle switch matching the Mapmodes style.
 *
 * @param {OnOffToggleProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let OnOffToggle: React.FC<OnOffToggleProps> = function (arg0_props) {
  //Convert from parameters
  let aria_label = arg0_props.ariaLabel
  let checked = Boolean(arg0_props.checked)
  let class_name = arg0_props.className || ''
  let compact = Boolean(arg0_props.compact)
  let data_test_attr = arg0_props.dataTestAttr
  let id = arg0_props.id
  let off_label_prop = arg0_props.offLabel
  let on_label_prop = arg0_props.onLabel
  let on_toggle = arg0_props.onToggle
  let title = arg0_props.title

  //Declare local instance variables
  let height_class = compact ? 'h-[22px]' : 'h-[var(--ui-control-height-sm)]'
  let { locale, t } = useLocalisation()
  let off_label = off_label_prop || t.mapmodes.off
  let on_label = on_label_prop || t.mapmodes.on
  let width_class = locale === 'fr' ? 'min-w-[80px]' : (compact ? 'min-w-[42px]' : 'min-w-[44px]')

  let extra_props: Record<string, string | undefined> = {}
  if (data_test_attr)
    extra_props[data_test_attr] = 'true'

  //Return statement
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={aria_label}
      data-flat-control={checked ? undefined : 'true'}
      data-on-off-toggle="true"
      title={title}
      onClick={() => on_toggle(!checked)}
      className={`${height_class} ${width_class} px-2 inline-flex items-center justify-center text-xs leading-none font-bold uppercase rounded-none border-0 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
        checked
          ? 'bg-primary text-primary-foreground hover:brightness-110'
          : 'bg-background hover:bg-muted text-muted-foreground hover:text-foreground'
      } ${class_name}`}
      {...extra_props}
    >
      {checked ? on_label : off_label}
    </button>
  )
}

export default OnOffToggle

