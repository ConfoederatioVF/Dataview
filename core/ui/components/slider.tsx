import * as React from 'react'
import { cn } from '@framework/utils/utils.ts'

export interface SliderProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'defaultValue' | 'onChange'> {
  defaultValue?: number[]
  disabled?: boolean
  inverted?: boolean
  max?: number
  min?: number
  name?: string
  onValueChange?: (arg0_value: number[]) => void
  onValueCommit?: (arg0_value: number[]) => void
  orientation?: 'horizontal' | 'vertical'
  step?: number
  value?: number[]
}

/**
 * Clamps and quantises a raw slider value to the configured [min, max] range and step increment.
 *
 * @param {number} arg0_raw
 * @param {number} arg1_min
 * @param {number} arg2_max
 * @param {number} arg3_step
 *
 * @returns {number}
 */
function snapSliderValue (arg0_raw: number, arg1_min: number, arg2_max: number, arg3_step: number): number {
  //Convert from parameters
  let max = arg2_max
  let min = arg1_min
  let raw = arg0_raw
  let step = arg3_step

  //Declare local instance variables
  let clamped = Math.min(max, Math.max(min, raw))
  let snapped: number

  //Function body
  if (step > 0 && Number.isFinite(step)) {
    let steps = Math.round((clamped - min)/step)
    let decimals = step < 1 ? Math.min(6, Math.ceil(-Math.log10(step)) + 1) : 0
    snapped = min + steps*step
    if (decimals > 0)
      snapped = Number(snapped.toFixed(decimals))
    snapped = Math.min(max, Math.max(min, snapped))
  } else {
    snapped = clamped
  }

  //Return statement
  return snapped
}

/**
 * Interactive range slider primitive component with zero passive-effect state sync churn.
 *
 * @param {SliderProps} arg0_props
 * @param {React.ForwardedRef<HTMLDivElement>} arg1_ref
 *
 * @returns {React.ReactElement}
 */
export let Slider = React.forwardRef<HTMLDivElement, SliderProps>(function (arg0_props, arg1_ref) {
  //Convert from parameters
  let {
    className,
    defaultValue,
    disabled = false,
    inverted = false,
    max = 100,
    min = 0,
    name,
    onKeyDown,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onValueChange,
    onValueCommit,
    orientation = 'horizontal',
    step = 1,
    value,
    ...rest_props
  } = arg0_props
  let ref = arg1_ref

  //Declare local instance variables
  let [internal_val, set_internal_val] = React.useState<number>(() => {
    let init = value?.[0] ?? defaultValue?.[0] ?? min
    return snapSliderValue(init, min, max, step)
  })
  let is_controlled = value !== undefined && value.length > 0
  let is_dragging_ref = React.useRef<boolean>(false)
  let last_emitted_ref = React.useRef<number>(NaN)
  let root_el_ref = React.useRef<HTMLDivElement | null>(null)
  let current_val = is_controlled
    ? Math.min(max, Math.max(min, Number.isFinite(value![0]) ? value![0] : min))
    : internal_val
  let span = max - min
  let raw_pct = span > 0 ? ((current_val - min)/span)*100 : 0
  let pct = Math.min(100, Math.max(0, inverted ? 100 - raw_pct : raw_pct))

  //Function body
  let assignRef = function (arg0_node: HTMLDivElement | null): void {
    root_el_ref.current = arg0_node
    if (typeof ref === 'function')
      ref(arg0_node)
    else if (ref)
      (ref as React.MutableRefObject<HTMLDivElement | null>).current = arg0_node
  }

  let emitValue = function (arg0_next: number, arg1_commit: boolean): void {
    let snapped = snapSliderValue(arg0_next, min, max, step)
    if (!is_controlled)
      set_internal_val(snapped)
    if (snapped !== last_emitted_ref.current || arg1_commit) {
      last_emitted_ref.current = snapped
      if (onValueChange && (!arg1_commit || snapped !== current_val))
        onValueChange([snapped])
      if (arg1_commit && onValueCommit)
        onValueCommit([snapped])
    }
  }

  let valueFromClientPos = function (arg0_client_x: number, arg1_client_y: number): number {
    let el = root_el_ref.current
    if (!el)
      return current_val
    let rect = el.getBoundingClientRect()
    let ratio: number
    if (orientation === 'vertical') {
      ratio = rect.height > 0 ? (rect.bottom - arg1_client_y)/rect.height : 0
    } else {
      ratio = rect.width > 0 ? (arg0_client_x - rect.left)/rect.width : 0
    }
    if (inverted)
      ratio = 1 - ratio
    ratio = Math.min(1, Math.max(0, ratio))
    return min + ratio*(max - min)
  }

  let handlePointerDown = function (arg0_e: React.PointerEvent<HTMLDivElement>): void {
    if (onPointerDown)
      onPointerDown(arg0_e)
    if (disabled || arg0_e.button !== 0)
      return
    arg0_e.preventDefault()
    is_dragging_ref.current = true
    last_emitted_ref.current = current_val
    try {
      arg0_e.currentTarget.setPointerCapture(arg0_e.pointerId)
    } catch {}
    let next_val = valueFromClientPos(arg0_e.clientX, arg0_e.clientY)
    emitValue(next_val, false)
  }

  let handlePointerMove = function (arg0_e: React.PointerEvent<HTMLDivElement>): void {
    if (onPointerMove)
      onPointerMove(arg0_e)
    if (!is_dragging_ref.current || disabled)
      return
    let next_val = valueFromClientPos(arg0_e.clientX, arg0_e.clientY)
    emitValue(next_val, false)
  }

  let handlePointerUp = function (arg0_e: React.PointerEvent<HTMLDivElement>): void {
    if (onPointerUp)
      onPointerUp(arg0_e)
    if (!is_dragging_ref.current)
      return
    is_dragging_ref.current = false
    try {
      if (arg0_e.currentTarget.hasPointerCapture(arg0_e.pointerId))
        arg0_e.currentTarget.releasePointerCapture(arg0_e.pointerId)
    } catch {}
    let next_val = valueFromClientPos(arg0_e.clientX, arg0_e.clientY)
    emitValue(next_val, true)
  }

  let handleKeyDown = function (arg0_e: React.KeyboardEvent<HTMLDivElement>): void {
    if (onKeyDown)
      onKeyDown(arg0_e)
    if (disabled)
      return
    let delta = 0
    let big_step = Math.max(step, span/10)
    if (arg0_e.key === 'ArrowRight' || arg0_e.key === 'ArrowUp') {
      delta = step
    } else if (arg0_e.key === 'ArrowLeft' || arg0_e.key === 'ArrowDown') {
      delta = -step
    } else if (arg0_e.key === 'PageUp') {
      delta = big_step
    } else if (arg0_e.key === 'PageDown') {
      delta = -big_step
    } else if (arg0_e.key === 'Home') {
      arg0_e.preventDefault()
      emitValue(min, true)
      return
    } else if (arg0_e.key === 'End') {
      arg0_e.preventDefault()
      emitValue(max, true)
      return
    } else {
      return
    }
    arg0_e.preventDefault()
    emitValue(current_val + (inverted ? -delta : delta), true)
  }

  //Return statement
  return (
    <div
      ref={assignRef}
      data-disabled={disabled ? '' : undefined}
      data-orientation={orientation}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      className={cn(
        'relative flex w-full touch-none select-none items-center py-1',
        disabled && 'opacity-50 pointer-events-none',
        className
      )}
      {...rest_props}
    >
      <span
        data-orientation={orientation}
        className="relative h-1.5 w-full grow overflow-hidden rounded-none bg-secondary"
      >
        <span
          data-orientation={orientation}
          className="absolute h-full bg-primary"
          style={inverted ? { left: `${pct}%`, right: 0 } : { left: 0, width: `${pct}%` }}
        />
      </span>
      <span
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-disabled={disabled || undefined}
        aria-valuemax={max}
        aria-valuemin={min}
        aria-valuenow={current_val}
        aria-orientation={orientation}
        data-orientation={orientation}
        onKeyDown={handleKeyDown}
        style={{ left: `calc(${pct}% + ${7 - 0.14*pct}px)`, transform: 'translateX(-50%)' }}
        className="absolute block h-3.5 w-3.5 rounded-none border-0 bg-black transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 cursor-grab active:cursor-grabbing"
      />
      {name ? <input type="hidden" name={name} value={current_val} /> : null}
    </div>
  )
})
Slider.displayName = 'Slider'
