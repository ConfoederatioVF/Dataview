/**
 * Canonical Deck.gl layer z-order compositor.
 * Assembles basemap, graticule, user-ordered rasters and overlays, and guarantees that
 * Nelson Native Names always render strictly above every raster layer and strictly beneath
 * every vector, settlement, and label overlay.
 *
 * @module core/ui/map/deck_layer_z_order
 */

export interface OrderedMapLayerBuckets {
  basemap: any[]
  circle_sizing: any[]
  custom_vector: any[]
  drawing: any[]
  graticule: any[]
  highlights: any[]
  historical_borders: any[]
  native_names: any[]
  rasters_by_id: Map<string, any[]>
  rsna: any[]
  spike_map: any[]
  stadester: any[]
}

export let DEFAULT_OVERLAY_TOP_TO_BOTTOM_ORDER: string[] = [
  'stadester',
  'custom_vector',
  'rsna',
  'historical_borders',
  'circle_sizing',
  'spike_map',
]


/**
 * Builds a canonical top-to-bottom Layer Order list combining any existing user ordering with newly enabled layers.
 * Top of list = highest z-index (rendered last / on top in Deck.gl).
 *
 * @param {string[]} arg0_existing_order
 * @param {string[]} arg1_enabled_raster_ids
 * @param {string[]} arg2_enabled_overlay_ids
 *
 * @returns {string[]}
 */
export function reconcileLayerZOrder (
  arg0_existing_order: string[],
  arg1_enabled_raster_ids: string[],
  arg2_enabled_overlay_ids: string[]
): string[] {
  //Convert from parameters
  let enabled_overlays = arg2_enabled_overlay_ids || []
  let enabled_rasters = arg1_enabled_raster_ids || []
  let existing = arg0_existing_order || []

  //Declare local instance variables
  let active_keys = new Set<string>()
  let out: string[] = []
  let seen = new Set<string>()

  //Function body
  for (let i = 0; i < enabled_overlays.length; i++)
    active_keys.add(enabled_overlays[i])
  for (let i = 0; i < enabled_rasters.length; i++)
    active_keys.add(`raster:${enabled_rasters[i]}`)

  //1. Keep existing order for keys that remain enabled
  for (let i = 0; i < existing.length; i++) {
    let k = existing[i]
    if (active_keys.has(k) && !seen.has(k)) {
      seen.add(k)
      out.push(k)
    }
  }

  //2. Insert any newly enabled overlays above rasters in canonical priority order
  let new_overlays: string[] = []
  for (let i = 0; i < DEFAULT_OVERLAY_TOP_TO_BOTTOM_ORDER.length; i++) {
    let ov = DEFAULT_OVERLAY_TOP_TO_BOTTOM_ORDER[i]
    if (active_keys.has(ov) && !seen.has(ov)) {
      seen.add(ov)
      new_overlays.push(ov)
    }
  }
  for (let i = 0; i < enabled_overlays.length; i++) {
    let ov = enabled_overlays[i]
    if (!seen.has(ov)) {
      seen.add(ov)
      new_overlays.push(ov)
    }
  }

  if (new_overlays.length > 0) {
    let first_raster_idx = out.findIndex((arg0_k) => arg0_k.startsWith('raster:'))
    if (first_raster_idx === -1)
      out = [...new_overlays, ...out]
    else
      out.splice(first_raster_idx, 0, ...new_overlays)
  }

  //3. Insert any newly enabled rasters directly above existing rasters (below overlays) so newly toggled-on rasters are immediately visible
  let new_rasters: string[] = []
  for (let i = enabled_rasters.length - 1; i >= 0; i--) {
    let rk = `raster:${enabled_rasters[i]}`
    if (!seen.has(rk)) {
      seen.add(rk)
      new_rasters.push(rk)
    }
  }
  if (new_rasters.length > 0) {
    let first_raster_idx = out.findIndex((arg0_k) => arg0_k.startsWith('raster:'))
    if (first_raster_idx === -1)
      out.push(...new_rasters)
    else
      out.splice(first_raster_idx, 0, ...new_rasters)
  }

  //Return statement
  return out
}


/**
 * Assembles the final bottom-to-top Deck.gl layer array obeying `arg1_z_order` (top-to-bottom),
 * whilst guaranteeing that `native_names` sits strictly above all raster layers and strictly beneath
 * every non-raster overlay layer.
 *
 * @param {OrderedMapLayerBuckets} arg0_buckets
 * @param {string[]} arg1_z_order
 *
 * @returns {any[]}
 */
export function assembleOrderedMapLayers (
  arg0_buckets: OrderedMapLayerBuckets,
  arg1_z_order: string[]
): any[] {
  //Convert from parameters
  let buckets = arg0_buckets
  let z_order = arg1_z_order || []

  //Declare local instance variables
  let combined: any[] = []
  let ordered_bottom_to_top: string[] = []
  let pushed_keys = new Set<string>()

  //Function body
  //1. Fixed base: basemap and graticule
  for (let i = 0; i < buckets.basemap.length; i++)
    if (buckets.basemap[i])
      combined.push(buckets.basemap[i])
  for (let i = 0; i < buckets.graticule.length; i++)
    if (buckets.graticule[i])
      combined.push(buckets.graticule[i])

  //2. Build full bottom-to-top order (reversing top-to-bottom UI z_order)
  for (let i = z_order.length - 1; i >= 0; i--) {
    let k = z_order[i]
    if (!pushed_keys.has(k)) {
      pushed_keys.add(k)
      ordered_bottom_to_top.push(k)
    }
  }

  //Ensure any active raster/overlay not explicitly listed in z_order still renders in canonical fallback order
  buckets.rasters_by_id.forEach((_arg0_layers, arg1_rid) => {
    let rk = `raster:${arg1_rid}`
    if (!pushed_keys.has(rk)) {
      pushed_keys.add(rk)
      ordered_bottom_to_top.unshift(rk)
    }
  })
  for (let i = DEFAULT_OVERLAY_TOP_TO_BOTTOM_ORDER.length - 1; i >= 0; i--) {
    let ov = DEFAULT_OVERLAY_TOP_TO_BOTTOM_ORDER[i]
    if (!pushed_keys.has(ov)) {
      pushed_keys.add(ov)
      ordered_bottom_to_top.push(ov)
    }
  }

  //3. Resolve bucket helper
  let pushBucketForKey = (arg0_key: string) => {
    let list: any[] | undefined
    if (arg0_key.startsWith('raster:')) {
      list = buckets.rasters_by_id.get(arg0_key.slice('raster:'.length))
    } else if (arg0_key === 'historical_borders') {
      list = buckets.historical_borders
    } else if (arg0_key === 'stadester') {
      list = buckets.stadester
    } else if (arg0_key === 'spike_map') {
      list = buckets.spike_map
    } else if (arg0_key === 'circle_sizing') {
      list = buckets.circle_sizing
    } else if (arg0_key === 'custom_vector') {
      list = buckets.custom_vector
    } else if (arg0_key === 'rsna') {
      list = buckets.rsna
    }
    if (list) {
      for (let i = 0; i < list.length; i++)
        if (list[i])
          combined.push(list[i])
    }
  }

  //4. Enforce Native Names invariant: strictly above all rasters and strictly underneath all overlays
  let last_raster_idx = -1
  for (let i = 0; i < ordered_bottom_to_top.length; i++) {
    let k = ordered_bottom_to_top[i]
    if (k.startsWith('raster:') && (buckets.rasters_by_id.get(k.slice('raster:'.length))?.length || 0) > 0)
      last_raster_idx = i
  }

  let first_overlay_idx = -1
  for (let i = 0; i < ordered_bottom_to_top.length; i++) {
    let k = ordered_bottom_to_top[i]
    if (!k.startsWith('raster:')) {
      first_overlay_idx = i
      break
    }
  }

  //Determine native_names insertion index: after last raster, or before first overlay if an overlay was dragged below a raster
  let native_insert_after_idx = last_raster_idx
  if (first_overlay_idx !== -1 && native_insert_after_idx >= first_overlay_idx)
    native_insert_after_idx = first_overlay_idx - 1

  let native_inserted = false
  let pushNativeNames = () => {
    if (native_inserted)
      return
    native_inserted = true
    for (let i = 0; i < buckets.native_names.length; i++)
      if (buckets.native_names[i])
        combined.push(buckets.native_names[i])
  }

  if (native_insert_after_idx < 0)
    pushNativeNames()

  for (let i = 0; i < ordered_bottom_to_top.length; i++) {
    pushBucketForKey(ordered_bottom_to_top[i])
    if (i === native_insert_after_idx)
      pushNativeNames()
  }
  pushNativeNames()

  //5. Interactive highlights & active drawing tool stay on top for clear editing feedback
  for (let i = 0; i < buckets.highlights.length; i++)
    if (buckets.highlights[i])
      combined.push(buckets.highlights[i])
  for (let i = 0; i < buckets.drawing.length; i++)
    if (buckets.drawing[i])
      combined.push(buckets.drawing[i])

  //Return statement
  return combined
}
