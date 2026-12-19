/**
 * Public barrel for Confoederatio Dataview URL state routing, permanent numeric-ID
 * registry resolution, and UF timestamp encoding/decoding.
 *
 * Re-exports modular sub-files (`url_id_registry`, `url_state_codec`,
 * `url_state_encoder`, `url_state_parser`) so all client and server callers
 * import from a single stable path.
 *
 * @module core/framework/utils/url_state
 */

export {
  getUrlIdRegistryData,
  initUrlIdRegistry,
  resolveSelectorOptionKeyToId,
  resolveSelectorOptionTokenToKey,
  resolveUrlKeyToId,
  resolveUrlTokenToKey,
  validateUrlIdRegistry,
  type UrlIdEntry,
  type UrlIdNamespace,
  type UrlIdRangeEntry,
  type UrlIdRegistryData,
  type UrlIdStatus,
  type UrlIdValidationResult,
} from './url_id_registry.ts'

export {
  applyCameraLngLatToViewState,
  extractCameraLngLat,
  formatCompactNumber,
  formatUrlDate,
  formatUrlUfTimestamp,
  isDateLockedToNow,
  isDynamicMapUrl,
  isShareableMapPathname,
  parseUrlDateToken,
  parseUrlUfTimestampToken,
  type LegendPosition,
  type ParsedDateResult,
  type ParsedUrlState,
  type ShareUrlDefaultsContext,
  type ShareUrlSnapshot,
  type UrlCameraState,
  type UrlDisplayOverride,
  type UrlRsnaOverride,
  type UrlVisualisationOverride,
} from './url_state_codec.ts'

export {
  buildCanonicalCapturePath,
  buildShareUrl,
} from './url_state_encoder.ts'

export {
  parseUrlState,
} from './url_state_parser.ts'
