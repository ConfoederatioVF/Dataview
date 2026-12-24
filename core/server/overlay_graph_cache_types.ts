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
  version: 1 | 2
  years: number[]
}

export interface OverlayGraphCombinedPayload {
  border_mode: OverlayGraphCacheBorderMode
  cities: OverlayGraphCityCache
  polities: OverlayGraphPolityCache
  stadester_dataset: string
  version: 1
  world_totals?: OverlayGraphWorldTotalsCache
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
}
