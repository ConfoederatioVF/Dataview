/**
 * Resolves an inherited `non_land_mask_layer` value across sub-layer, layer, and dataset levels.
 * Explicit `false` or `null` disables external land masking for that layer (returning `null`).
 *
 * @param {any[]} arg0_candidates
 *
 * @returns {string | null | undefined}
 */
export let resolveNonLandMaskLayerConfig = function (arg0_candidates: any[]): string | null | undefined {
  //Convert from parameters
  let candidates = arg0_candidates

  //Function body
  for (let i = 0; i < candidates.length; i++) {
    let raw = candidates[i]
    if (raw === undefined)
      continue
    if (raw === false || raw === null)
      return null
    let str = String(raw).trim()
    if (str.length > 0)
      return str
  }

  //Return statement
  return undefined
}


/**
 * Resolves an inherited `non_land_opacity` value across sub-layer, layer, and dataset levels.
 * Explicit `false` or `null` disables seaborne opacity for that layer (returning `undefined`).
 *
 * @param {any[]} arg0_candidates
 *
 * @returns {number | undefined}
 */
export let resolveNonLandOpacityConfig = function (arg0_candidates: any[]): number | undefined {
  //Convert from parameters
  let candidates = arg0_candidates

  //Function body
  for (let i = 0; i < candidates.length; i++) {
    let raw = candidates[i]
    if (raw === undefined)
      continue
    if (raw === false || raw === null)
      return undefined
    let num = Number(raw)
    if (Number.isFinite(num))
      return Math.max(0, Math.min(1, num))
  }

  //Return statement
  return undefined
}
