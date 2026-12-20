/**
 * Centred non-interactive on-screen countdown overlay displayed during Playback Scheduler
 * Delay blocks when countdown visibility is toggled ON (inspired by video capture countdowns).
 *
 * @module core/ui/bottombar/playback_countdown_overlay
 */

import React from 'react'
import { createPortal } from 'react-dom'

export interface PlaybackCountdownOverlayProps {
  remainingSec: number | null
  totalSec: number
}

let RING_RADIUS = 56
let RING_CIRCUMFERENCE = 2*Math.PI*RING_RADIUS


/**
 * Renders a crisp centred countdown ring and digit during active Playback Scheduler delays.
 *
 * @param {PlaybackCountdownOverlayProps} arg0_props
 *
 * @returns {React.ReactPortal | null}
 */
export let PlaybackCountdownOverlay: React.FC<PlaybackCountdownOverlayProps> = function (arg0_props) {
  //Convert from parameters
  let remaining_sec = arg0_props.remainingSec
  let total_sec = Math.max(0.1, arg0_props.totalSec || 1)

  //Guard clauses
  if (remaining_sec === null || remaining_sec <= 0 || typeof document === 'undefined')
    return null

  //Declare local instance variables
  let display_digit = Math.max(1, Math.ceil(remaining_sec))
  let frac = Math.max(0, Math.min(1, remaining_sec/total_sec))
  let dash_offset = RING_CIRCUMFERENCE*(1 - frac)

  let overlay = (
    <div
      data-playback-countdown="true"
      className="fixed inset-0 z-[9200] pointer-events-none flex items-center justify-center select-none font-sans"
      aria-live="assertive"
    >
      <div
        className="relative flex items-center justify-center shadow-2xl"
        style={{
          backgroundColor: 'rgba(15, 15, 15, 0.80)',
          border: '1px solid rgba(255, 255, 255, 0.18)',
          borderRadius: '9999px',
          height: '132px',
          width: '132px',
        }}
      >
        <svg
          width="132"
          height="132"
          viewBox="0 0 132 132"
          className="absolute inset-0 -rotate-90"
          aria-hidden="true"
        >
          <circle
            cx="66"
            cy="66"
            r={RING_RADIUS}
            fill="none"
            stroke="rgba(255, 255, 255, 0.14)"
            strokeWidth="5"
          />
          <circle
            cx="66"
            cy="66"
            r={RING_RADIUS}
            fill="none"
            stroke="rgb(200, 40, 40)"
            strokeWidth="5"
            strokeDasharray={RING_CIRCUMFERENCE}
            strokeDashoffset={dash_offset}
            strokeLinecap="butt"
          />
        </svg>
        <span
          className="font-bold text-white tabular-nums leading-none"
          style={{
            fontSize: '54px',
            textShadow: '0 2px 10px rgba(0, 0, 0, 0.75)',
          }}
        >
          {display_digit}
        </span>
      </div>
    </div>
  )

  //Return statement
  return createPortal(overlay, document.body)
}

export default PlaybackCountdownOverlay
