import React from 'react'
import { cn } from '@framework/utils/utils.ts'
import { Icon } from '@ui/components/icon'

export interface CheckboxProps {
  ariaLabel?: string
  checked: boolean
  className?: string
  dataAttr?: string
  disabled?: boolean
  id?: string
  label?: React.ReactNode
  onCheckedChange: (arg0_checked: boolean) => void
}

/**
 * Custom sharp-bordered checkbox component matching Dataview's dark/light mode palette
 * and Material Icons styling, replacing default browser checkbox inputs.
 *
 * @param {CheckboxProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let Checkbox: React.FC<CheckboxProps> = function (
  arg0_props: CheckboxProps
): React.ReactElement {
  //Convert from parameters
  let aria_label = arg0_props.ariaLabel
  let checked = Boolean(arg0_props.checked)
  let class_name = arg0_props.className || ''
  let data_attr = arg0_props.dataAttr
  let disabled = Boolean(arg0_props.disabled)
  let id = arg0_props.id
  let label = arg0_props.label
  let on_checked_change = arg0_props.onCheckedChange

  //Return statement
  return (
    <button
      id={id}
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={aria_label}
      data-checkbox={data_attr}
      data-state={checked ? 'checked' : 'unchecked'}
      disabled={disabled}
      onClick={() => {
        if (!disabled)
          on_checked_change(!checked)
      }}
      className={cn(
        'inline-flex items-center gap-1.5 min-h-[var(--ui-control-height-sm)] text-[var(--body-font-size)] select-none whitespace-nowrap cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50 disabled:cursor-not-allowed',
        checked ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
        class_name
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'w-3.5 h-3.5 rounded-none border inline-flex items-center justify-center shrink-0 transition-colors',
          checked
            ? 'border-primary bg-primary text-primary-foreground'
            : 'border-muted-foreground/60 bg-background'
        )}
      >
        {checked && (
          <Icon name="check" size={11} className="leading-none" />
        )}
      </span>
      {label !== undefined && label !== null && (
        <span className="leading-none">{label}</span>
      )}
    </button>
  )
}
