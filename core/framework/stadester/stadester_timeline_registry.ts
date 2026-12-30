export interface StadesterTimelineWindowSpec {
  bboxKey?: string
  borderDataset?: string
  dataset: string
  endYear: number
  includeAliases: boolean
  maxCities: number
  minPop: number
  startYear: number
  step?: number
}

export interface AlignedTimelineWindow {
  endYear: number
  startYear: number
  step: number
  windowLen: number
}

let active_windows = new Map<string, StadesterTimelineWindowSpec>()
let live_playback_owner_dataset: string | null = null


/**
 * Marks whether `useStadesterTimelinePrebake` (pack + parallel `LIVE_DIRECT_SYNC`) currently owns live playback for a dataset.
 *
 * @param {string | null} arg0_dataset
 *
 * @returns {void}
 */
export function setStadesterLivePlaybackOwner (arg0_dataset: string | null): void {
  live_playback_owner_dataset = arg0_dataset
}


/**
 * Builds canonical window key for deduplicating active Stadestér timeline pack requests.
 *
 * @param {StadesterTimelineWindowSpec} arg0_spec
 *
 * @returns {string}
 */
export function buildStadesterTimelineWindowKey (arg0_spec: StadesterTimelineWindowSpec): string {
  //Convert from parameters
  let s = arg0_spec

  //Return statement
  return `${s.dataset}:${s.borderDataset || 'defacto_borders'}:${s.startYear}:${s.endYear}:s${s.step ?? 1}:${s.minPop}:${s.maxCities}:${s.includeAliases ? 1 : 0}:${s.bboxKey || ''}`
}


/**
 * Registers a Stadestér timeline window as active/cached so `useStadesterCities` skips redundant per-year HTTP fetches during playback.
 *
 * @param {StadesterTimelineWindowSpec} arg0_spec
 *
 * @returns {void}
 */
export function registerStadesterTimelineWindow (arg0_spec: StadesterTimelineWindowSpec): void {
  let key = buildStadesterTimelineWindowKey(arg0_spec)
  if (active_windows.has(key))
    active_windows.delete(key)
  for (; active_windows.size >= 32;) {
    let oldest = active_windows.keys().next().value
    if (oldest !== undefined)
      active_windows.delete(oldest)
    else
      break
  }
  active_windows.set(key, arg0_spec)
}


/**
 * Removes a failed/cancelled Stadestér timeline window so per-year fallback remains available.
 *
 * @param {StadesterTimelineWindowSpec} arg0_spec
 *
 * @returns {void}
 */
export function unregisterStadesterTimelineWindow (arg0_spec: StadesterTimelineWindowSpec): void {
  active_windows.delete(buildStadesterTimelineWindowKey(arg0_spec))
}


/**
 * Clears all registered Stadestér timeline windows (e.g. on backend cache rebuild).
 *
 * @returns {void}
 */
export function clearStadesterTimelineWindows (): void {
  active_windows.clear()
}


/**
 * Checks whether an active or cached `STADTL01` timeline pack covers the requested year and query parameters.
 *
 * @param {string} arg0_dataset
 * @param {number} arg1_year
 * @param {number} arg2_min_pop
 * @param {number} arg3_max_cities
 * @param {boolean} arg4_include_aliases
 *
 * @returns {boolean}
 */
export function isStadesterTimelineWindowCovered (
  arg0_dataset: string,
  arg1_year: number,
  arg2_min_pop: number,
  arg3_max_cities: number,
  arg4_include_aliases: boolean,
  arg5_border_dataset?: string
): boolean {
  let border_ds = arg5_border_dataset || 'defacto_borders'
  if (live_playback_owner_dataset !== null && live_playback_owner_dataset === `${arg0_dataset}:${border_ds}`)
    return true
  for (let w of active_windows.values()) {
    if (
      w.dataset === arg0_dataset &&
      (w.borderDataset || 'defacto_borders') === border_ds &&
      arg1_year >= w.startYear &&
      arg1_year <= w.endYear &&
      Math.abs(w.minPop - arg2_min_pop) < 1e-6 &&
      (w.maxCities === arg3_max_cities || Boolean(w.bboxKey)) &&
      w.includeAliases === arg4_include_aliases
    ) {
      return true
    }
  }
  return false
}


/**
 * Computes fixed, aligned playback bucket `[startYear, endYear]` with speed-adaptive `step` so
 * slow scheduled playback (`<= 6 yrs/s`) updates every single year while ultra-fast historical
 * scrubbing (`> 20 yrs/s`) uses coarser steps without sliding-window storms.
 *
 * @param {number} arg0_year
 * @param {boolean} arg1_is_mobile
 * @param {boolean} [arg2_is_zoomed_bbox=false]
 * @param {number} [arg3_years_per_sec]
 *
 * @returns {AlignedTimelineWindow}
 */
export function resolveStadesterPlaybackWindow (
  arg0_year: number,
  arg1_is_mobile: boolean,
  arg2_is_zoomed_bbox?: boolean,
  arg3_years_per_sec?: number
): AlignedTimelineWindow {
  //Convert from parameters
  let is_mobile = arg1_is_mobile
  let is_zoomed_bbox = Boolean(arg2_is_zoomed_bbox)
  let y = Math.max(-10000, Math.min(2026, Math.floor(arg0_year)))
  let yps = (arg3_years_per_sec !== undefined && Number.isFinite(arg3_years_per_sec) && arg3_years_per_sec > 0)
    ? arg3_years_per_sec
    : undefined

  //Declare local instance variables
  let frames_per_bucket = is_mobile ? 16 : (is_zoomed_bbox ? 20 : 80)

  let resolveStep = (arg0_era_max: number): number => {
    if (yps === undefined)
      return arg0_era_max
    if (yps <= 6)
      return 1
    if (yps <= 20)
      return Math.min(arg0_era_max, 5)
    if (yps <= 60)
      return Math.min(arg0_era_max, 10)
    if (yps <= 200)
      return Math.min(arg0_era_max, 50)
    return arg0_era_max
  }

  //Function body
  if (y >= 1950) {
    if (!is_mobile && !is_zoomed_bbox)
      return { endYear: 2026, startYear: 1950, step: 1, windowLen: 80 }
    let idx = Math.floor((y - 1950)/frames_per_bucket)
    let start_y = 1950 + idx*frames_per_bucket
    let end_y = Math.min(2026, start_y + frames_per_bucket - 1)
    return { endYear: end_y, startYear: start_y, step: 1, windowLen: frames_per_bucket }
  }

  if (y >= 1790) {
    let idx = Math.floor((1949 - y)/frames_per_bucket)
    let end_y = 1949 - idx*frames_per_bucket
    let start_y = Math.max(1790, end_y - frames_per_bucket + 1)
    return { endYear: end_y, startYear: start_y, step: 1, windowLen: frames_per_bucket }
  }

  if (y >= 1000) {
    let step = resolveStep(5)
    let span = frames_per_bucket*step
    let idx = Math.floor((1789 - y)/span)
    let end_y = 1789 - idx*span
    let start_y = Math.max(1000, end_y - span + 1)
    return { endYear: end_y, startYear: start_y, step, windowLen: frames_per_bucket }
  }

  if (y >= -1000) {
    let step = resolveStep(10)
    let span = frames_per_bucket*step
    let idx = Math.floor((999 - y)/span)
    let end_y = 999 - idx*span
    let start_y = Math.max(-1000, end_y - span + 1)
    if (start_y === 0)
      start_y = 1
    if (end_y === 0)
      end_y = -1
    return { endYear: end_y, startYear: start_y, step, windowLen: frames_per_bucket }
  }

  if (y >= -3500) {
    let step = resolveStep(50)
    let span = frames_per_bucket*step
    let idx = Math.floor((-1001 - y)/span)
    let end_y = -1001 - idx*span
    let start_y = Math.max(-3500, end_y - span + 1)
    return { endYear: end_y, startYear: start_y, step, windowLen: frames_per_bucket }
  }

  let step = resolveStep(100)
  let span = frames_per_bucket*step
  let idx = Math.floor((-3501 - y)/span)
  let end_y = -3501 - idx*span
  let start_y = Math.max(-10000, end_y - span + 1)

  //Return statement
  return { endYear: end_y, startYear: start_y, step, windowLen: frames_per_bucket }
}


/**
 * Snaps an arbitrary playback year down to the latest valid frame year <= `arg0_year` produced by
 * `arg1_win` (`step >= 1`) so vector layers never jump ahead of the playhead.
 *
 * @param {number} arg0_year
 * @param {AlignedTimelineWindow} arg1_win
 *
 * @returns {number}
 */
export function snapYearToAlignedWindow (arg0_year: number, arg1_win: AlignedTimelineWindow): number {
  //Convert from parameters
  let win = arg1_win
  let y = Math.floor(arg0_year)

  //Guard clauses
  if (win.step <= 1)
    return y === 0 ? 1 : Math.max(win.startYear, Math.min(win.endYear, y))

  //Function body
  let clamped = Math.max(win.startYear, Math.min(win.endYear, y))
  let offset = Math.floor((clamped - win.startYear)/win.step)*win.step
  let snapped = Math.min(win.endYear, win.startYear + offset)
  if (snapped === 0)
    snapped = 1

  //Return statement
  return snapped
}
