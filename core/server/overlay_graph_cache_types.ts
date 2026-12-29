/**
 * Compact serialisation types shared between the Overlay Graph prebake compiler,
 * server API routes, and client playback engine.
 *
 * @module core/server/overlay_graph_cache_types
 */

export type OverlayGraphCacheBorderMode = 'defacto' | 'dejure'

export interface OverlayGraphPolityEntity {
  /** Default hex fill colour (e.g. `#3b82f6`). */
  c: string
  /** Canonical Atlas entity identifier. */
  id: string
  /** Canonical display name (latest observed non-empty polity name). */
  n: string
}

export interface OverlayGraphPolityFrame {
  /** Optional parallel array of geodesic territory area in km², rounded integer. */
  a?: number[]
  /** Optional sparse map (`row_idx -> strings_idx`) when frame colour differs from entity default. */
  c?: Record<string, number>
  /** Parallel array of entity indices into `entities[]`. */
  e: number[]
  /** Parallel array of total GDP (PPP, FY$2000), rounded integer. */
  g: number[]
  /** Parallel array of 4K population-weighted Gini (`0..100`, 2 decimals; `-1` when unavailable). */
  i: number[]
  /** Optional sparse map (`row_idx -> strings_idx`) when historical name differs from entity default. */
  n?: Record<string, number>
  /** Parallel array of total population, rounded integer. */
  p: number[]
}

export interface OverlayGraphPolityCache {
  border_mode: OverlayGraphCacheBorderMode
  compiled_at: string
  entities: OverlayGraphPolityEntity[]
  frames: OverlayGraphPolityFrame[]
  military_occupations_excluded: boolean
  raster_grid: [number, number]
  region_preset?: string
  strings: string[]
  version: 1
  years: number[]
}

export interface OverlayGraphCityFrame {
  /** Parallel array of city key indices into `keys[]`. */
  k: number[]
  /** Parallel array of historical city name indices into `names[]`. */
  n: number[]
  /** Parallel array of city populations (rounded integers, sorted descending). */
  p: number[]
  /** Parallel array of region indices into `regions[]` (`-1` when unmapped). */
  r: number[]
}

export interface OverlayGraphCityCache {
  compiled_at: string
  dataset: string
  frames: OverlayGraphCityFrame[]
  keys: string[]
  max_cities_per_year: number
  names: string[]
  region_preset?: string
  regions: string[]
  version: 1
  years: number[]
}

export interface OverlayGraphContinentSeries {
  /** Default hex colour for this continent (e.g. `#ef4444`). */
  c: string
  /** Parallel array of total GDP (PPP, FY$2000), rounded integer, aligned with `years[]`. */
  g: number[]
  /** Parallel array of 4K population-weighted Gini (`0..100`, 2 decimals; `-1` when unavailable). */
  i: number[]
  /** Canonical continent identifier (`africa`, `asia`, `europe`, `north_america`, `oceania`, `south_america`). */
  id: string
  /** Canonical English display name (e.g. `Asia`). */
  n: string
  /** Parallel array of total population, rounded integer, aligned with `years[]`. */
  p: number[]
}

export interface OverlayGraphWorldTotalsCache {
  compiled_at: string
  continents?: OverlayGraphContinentSeries[]
  gdp: number[]
  pop: number[]
  region_preset?: string
  version: 1 | 2
  years: number[]
}

export interface OverlayGraphCombinedPayload {
  border_mode: OverlayGraphCacheBorderMode
  cities: OverlayGraphCityCache
  polities: OverlayGraphPolityCache
  region_preset?: string
  stadester_dataset: string
  version: 1
  world_totals?: OverlayGraphWorldTotalsCache
}

export interface OverlayGraphPyramidFrame {
  /** Optional sparse colour overrides (`row_idx -> strings_idx`). */
  c?: Record<string, number>
  /** Entity indices into `entities[]` (top N by total population at this year). */
  e: number[]
  /** Optional sparse name overrides (`row_idx -> strings_idx`). */
  n?: Record<string, number>
  /** Total demographic population per entity (rounded integer). */
  p: number[]
  /**
   * Flat basis-point proportional cohort array (`length = e.length * 36`),
   * where `0..17` are Female cohorts and `18..35` are Male cohorts, each summing to `~10000` (`100%`).
   */
  s: number[]
  /** World 36-cohort proportional shares in basis points (`0..10000`). */
  w: number[]
  /** World total demographic population for this year. */
  wp: number
}

export interface OverlayGraphPyramidsCache {
  border_mode: OverlayGraphCacheBorderMode
  cohorts: string[]
  compiled_at: string
  entities: OverlayGraphPolityEntity[]
  frames: OverlayGraphPyramidFrame[]
  max_polities_per_year: number
  region_preset?: string
  strings: string[]
  version: 1
  years: number[]
}

export interface OverlayGraphSectorFrame {
  /** Optional sparse colour overrides (`row_idx -> strings_idx`). */
  c?: Record<string, number>
  /** Entity indices into `entities[]` (top N economies by GDP PPP at this year). */
  e: number[]
  /** Total GDP (PPP, rounded integer) for each ranked entity. */
  g: number[]
  /** Optional sparse name overrides (`row_idx -> strings_idx`). */
  n?: Record<string, number>
  /**
   * Flat basis-point active-workforce share array (`length = e.length * 4`),
   * ordered `[agriculture, informal_labour, manufacturing, services]` summing to `10000`.
   */
  s: number[]
  /** World active-workforce shares in basis points `[agriculture, informal_labour, manufacturing, services]`. */
  w: [number, number, number, number]
}

export interface OverlayGraphSectorsCache {
  border_mode: OverlayGraphCacheBorderMode
  compiled_at: string
  entities: OverlayGraphPolityEntity[]
  frames: OverlayGraphSectorFrame[]
  max_polities_per_year: number
  region_preset?: string
  sectors: ['agriculture', 'informal_labour', 'manufacturing', 'services']
  strings: string[]
  version: 1
  years: number[]
}

/** `0` = politics & diplomacy (salmon), `1` = society & culture (green), `2` = inventions & discoveries (cyan). */
export type OverlayGraphEventCategory = 0 | 1 | 2

export interface OverlayGraphEventItem {
  /** Category code: `0` politics, `1` society, `2` inventions. */
  c: OverlayGraphEventCategory
  /** Optional formatted date prefix (e.g. `~3200BC`, `~524AD`, `1453AD`, `1969AD`). */
  d?: string
  /** Concise historical event description. */
  t: string
  /** Signed historical year (negative = BC, positive = AD; no year 0). */
  y: number
}

export interface OverlayGraphEventsCache {
  compiled_at: string
  events: OverlayGraphEventItem[]
  region_preset?: string
  sources: string[]
  version: 1
}

export interface OverlayGraphCacheStatusEntry {
  bytes: number
  exists: boolean
  file_path: string
  mtime_iso: string | null
}

export interface OverlayGraphCacheStatus {
  cities: Record<string, OverlayGraphCacheStatusEntry>
  defacto: OverlayGraphCacheStatusEntry
  dejure: OverlayGraphCacheStatusEntry
  events?: OverlayGraphCacheStatusEntry
  pyramids_defacto?: OverlayGraphCacheStatusEntry
  pyramids_dejure?: OverlayGraphCacheStatusEntry
  refresh?: {
    active_step: string | null
    checked_at: string
    compiling: boolean
    is_fresh: boolean
    last_completed_at: string | null
    last_error: string | null
    missing_count: number
    stale_count: number
  }
  sectors_defacto?: OverlayGraphCacheStatusEntry
  sectors_dejure?: OverlayGraphCacheStatusEntry
}
