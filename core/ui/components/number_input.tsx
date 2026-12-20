import * as React from 'react'
import { ChevronUp, ChevronDown } from 'lucide-react'
import { cn } from '@framework/utils/utils.ts'

export interface NumberInputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'onChange'> {
  compact?: boolean
  containerClassName?: string
  max?: number
  min?: number
  onChange: (value: string) => void
  precision?: number
  step?: number | string
  suffix?: string
  value: number | string
}

/**
 * NumberInput provides numeric input with integrated increment/decrement stepper controls.
 */
export let NumberInput = React.forwardRef<HTMLInputElement, NumberInputProps>(
  function (arg0_props, arg1_ref) {
    //Convert from parameters
    let props = arg0_props
    let ref = arg1_ref
    let {
      className,
      compact = false,
      containerClassName: container_class_name,
      disabled,
      max,
      min,
      onBlur: on_blur,
      onChange: on_change,
      onFocus: on_focus,
      onKeyDown: on_key_down,
      precision,
      step = 1,
      suffix,
      value,
      ...rest_props
    } = props

    //Declare local instance variables
    let display_value: string
    let draft_value: string
    let external_value_str = (value === undefined || value === null) ? '' : String(value)
    let handle_blur: (arg0_e: React.FocusEvent<HTMLInputElement>) => void
    let handle_change: (arg0_e: React.ChangeEvent<HTMLInputElement>) => void
    let handle_focus: (arg0_e: React.FocusEvent<HTMLInputElement>) => void
    let handle_key_down: (arg0_e: React.KeyboardEvent<HTMLInputElement>) => void
    let handle_step: (arg0_delta: number) => void
    let is_focused: boolean
    let num_step = typeof step === 'string' ? (step === 'any' ? 1 : parseFloat(step) || 1) : step
    let set_draft_value: React.Dispatch<React.SetStateAction<string>>
    let set_is_focused: React.Dispatch<React.SetStateAction<boolean>>

    //Function body
    ;[draft_value, set_draft_value] = React.useState<string>(external_value_str)
    ;[is_focused, set_is_focused] = React.useState<boolean>(false)

    display_value = is_focused ? draft_value : external_value_str

    handle_step = function (arg0_delta: number) {
      let delta = arg0_delta
      if (disabled)
        return

      let raw_src = is_focused ? draft_value : external_value_str
      let normalised_src = raw_src.trim().replace(/,/g, '.')
      let parsed = parseFloat(normalised_src)
      let current = Number.isFinite(parsed) ? parsed : 0
      let next = current + delta*num_step

      if (min !== undefined && next < min)
        next = min
      if (max !== undefined && next > max)
        next = max

      let p = precision !== undefined ? precision : num_step < 1 ? Math.min(6, (num_step.toString().split('.')[1] || '').length + 1) : 2
      let formatted = parseFloat(next.toFixed(p)).toString()
      set_draft_value(formatted)
      on_change(formatted)
    }

    handle_change = function (arg0_e: React.ChangeEvent<HTMLInputElement>) {
      let raw = arg0_e.target.value
      let partial_pattern = /^-?(\d*([.,]\d*)?([eE][+-]?\d*)?)?$/
      if (!partial_pattern.test(raw))
        return

      set_draft_value(raw)
      let norm = raw.trim().replace(/,/g, '.')
      if (norm === '') {
        on_change('')
        return
      }
      if (norm !== '-' && norm !== '.' && norm !== '-.' && !norm.endsWith('.') && !/[eE][+-]?$/.test(norm)) {
        let parsed = Number(norm)
        if (Number.isFinite(parsed))
          on_change(norm)
      }
    }

    handle_focus = function (arg0_e: React.FocusEvent<HTMLInputElement>) {
      set_is_focused(true)
      set_draft_value(external_value_str)
      if (on_focus)
        on_focus(arg0_e)
    }

    handle_blur = function (arg0_e: React.FocusEvent<HTMLInputElement>) {
      set_is_focused(false)
      let norm = draft_value.trim().replace(/,/g, '.')
      if (norm === '' || norm === '-' || norm === '.' || norm === '-.' || /[eE][+-]?$/.test(norm)) {
        if (norm === '' && typeof value !== 'number') {
          set_draft_value('')
          on_change('')
        } else {
          set_draft_value(external_value_str)
        }
      } else {
        let parsed = Number(norm)
        if (Number.isFinite(parsed)) {
          let committed = norm.endsWith('.') ? String(parsed) : norm
          set_draft_value(committed)
          on_change(committed)
        } else {
          set_draft_value(external_value_str)
        }
      }
      if (on_blur)
        on_blur(arg0_e)
    }

    handle_key_down = function (arg0_e: React.KeyboardEvent<HTMLInputElement>) {
      if (arg0_e.key === 'ArrowUp') {
        arg0_e.preventDefault()
        handle_step(1)
        return
      }
      if (arg0_e.key === 'ArrowDown') {
        arg0_e.preventDefault()
        handle_step(-1)
        return
      }
      if (arg0_e.key === 'Enter') {
        let norm = draft_value.trim().replace(/,/g, '.')
        if (norm !== '' && norm !== '-' && norm !== '.' && norm !== '-.' && !/[eE][+-]?$/.test(norm)) {
          let parsed = Number(norm)
          if (Number.isFinite(parsed)) {
            let committed = norm.endsWith('.') ? String(parsed) : norm
            set_draft_value(committed)
            on_change(committed)
          }
        }
      }
      if (on_key_down)
        on_key_down(arg0_e)
    }

    //Return statement
    return (
      <div
        data-number-input="true"
        className={cn(
          'relative flex items-center h-[var(--ui-control-height)] min-h-[var(--ui-control-height-sm)] w-full rounded-none border border-input bg-background bg-clip-padding transition-colors focus-within:ring-1 focus-within:ring-ring overflow-hidden',
          disabled && 'opacity-50 cursor-not-allowed',
          container_class_name
        )}
      >
        <input
          type="text"
          inputMode="decimal"
          value={display_value}
          onChange={handle_change}
          onFocus={handle_focus}
          onBlur={handle_blur}
          onKeyDown={handle_key_down}
          disabled={disabled}
          ref={ref}
          className={cn(
            'flex-1 min-w-0 h-full w-full bg-transparent tabular-nums text-xs leading-none text-foreground placeholder:text-muted-foreground focus:outline-none disabled:cursor-not-allowed',
            compact ? 'px-1.5 py-0' : 'px-2 py-1',
            className
          )}
          {...rest_props}
        />

        {suffix && (
          <span className="pr-1.5 text-xs leading-none text-muted-foreground font-medium select-none shrink-0 pointer-events-none">
            {suffix}
          </span>
        )}

        {/* Custom Stepper Buttons */}
        <div
          className={cn(
            'flex flex-col h-full border-l border-input/60 bg-muted/30 shrink-0',
            compact ? 'w-4' : 'w-5'
          )}
        >
          <button
            type="button"
            tabIndex={-1}
            disabled={disabled || (max !== undefined && parseFloat(String(display_value).replace(/,/g, '.')) >= max)}
            onMouseDown={(arg0_e) => arg0_e.preventDefault()}
            onClick={() => handle_step(1)}
            aria-label="Increase value"
            className="flex-1 min-h-0 flex items-center justify-center hover:bg-muted/80 text-foreground transition-colors cursor-pointer border-b border-input/40 select-none disabled:opacity-35"
          >
            <ChevronUp className="w-2.5 h-2.5 shrink-0 text-current" />
          </button>
          <button
            type="button"
            tabIndex={-1}
            disabled={disabled || (min !== undefined && parseFloat(String(display_value).replace(/,/g, '.')) <= min)}
            onMouseDown={(arg0_e) => arg0_e.preventDefault()}
            onClick={() => handle_step(-1)}
            aria-label="Decrease value"
            className="flex-1 min-h-0 flex items-center justify-center hover:bg-muted/80 text-foreground transition-colors cursor-pointer select-none disabled:opacity-35"
          >
            <ChevronDown className="w-2.5 h-2.5 shrink-0 text-current" />
          </button>
        </div>
      </div>
    )
  }
)
NumberInput.displayName = 'NumberInput'

export default NumberInput
