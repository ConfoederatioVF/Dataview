export interface StadesterTimelineWindowSpec {
  dataset: string
  endYear: number
  includeAliases: boolean
  maxCities: number
  minPop: number
  startYear: number
}

let active_windows = new Map<string, StadesterTimelineWindowSpec>()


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
  return `${s.dataset}:${s.startYear}:${s.endYear}:${s.minPop}:${s.maxCities}:${s.includeAliases ? 1 : 0}`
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
  arg4_include_aliases: boolean
): boolean {
  for (let w of active_windows.values()) {
    if (
      w.dataset === arg0_dataset &&
      arg1_year >= w.startYear &&
      arg1_year <= w.endYear &&
      Math.abs(w.minPop - arg2_min_pop) < 1e-6 &&
      w.maxCities === arg3_max_cities &&
      w.includeAliases === arg4_include_aliases
    ) {
      return true
    }
  }
  return false
}


/**
 * Computes canonical rolling playback window `[startYear, endYear]` aligned to the server's prewarmed `1950..2025` pack on desktop.
 *
 * @param {number} arg0_year
 * @param {boolean} arg1_is_mobile
 *
 * @returns {{ endYear: number; startYear: number; windowLen: number }}
 */
export function resolveStadesterPlaybackWindow (
  arg0_year: number,
  arg1_is_mobile: boolean
): { endYear: number; startYear: number; windowLen: number } {
  let win_len = arg1_is_mobile ? 16 : 80
  if (!arg1_is_mobile && arg0_year >= 1950 && arg0_year <= 2026)
    return { endYear: 2026, startYear: 1950, windowLen: win_len }
  let start_y = Math.max(-3500, Math.min(2026, Math.floor(arg0_year)))
  let end_y = Math.min(2026, start_y + win_len - 1)
  return { endYear: end_y, startYear: start_y, windowLen: win_len }
}
