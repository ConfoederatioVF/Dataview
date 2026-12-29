/**
 * Canonical Deck.gl layer z-order compositor.
 * Assembles basemap, graticule, and user-ordered rasters, overlays, and Nelson Native Names.
 * By default Native Names sit above rasters and beneath overlays, whilst remaining freely
 * reorderable by the user via Analysis -> Layer Order.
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
  historical_borders_strokes?: any[]
  national_labels?: any[]
  native_names: any[]
  rasters_by_id: Map<string, any[]>
  rsna: any[]
  spike_map: any[]
  stadester: any[]
  stadester_labels?: any[]
  statistical_regions?: any[]
  statistical_regions_fills?: any[]
}

export let DEFAULT_OVERLAY_TOP_TO_BOTTOM_ORDER: string[] = [
  'historical_borders_strokes',
  'stadester',
  'custom_vector',
  'rsna',
  'historical_borders',
  'circle_sizing',
  'spike_map',
  'native_names',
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

  //2. Insert any newly enabled overlays at their canonical priority position (above lower-priority overlays & rasters)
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

  for (let i = 0; i < new_overlays.length; i++) {
    let ov = new_overlays[i]
    let ov_rank = DEFAULT_OVERLAY_TOP_TO_BOTTOM_ORDER.indexOf(ov)
    if (ov_rank === -1)
      ov_rank = DEFAULT_OVERLAY_TOP_TO_BOTTOM_ORDER.length
    let insert_idx = out.length
    if (ov === 'historical_borders_strokes') {
      let stad_pos = out.indexOf('stadester')
      if (stad_pos !== -1) {
        out.splice(stad_pos, 0, ov)
        continue
      }
    }
    for (let x = 0; x < out.length; x++) {
      let cur_k = out[x]
      if (cur_k.startsWith('raster:')) {
        insert_idx = x
        break
      }
      let cur_rank = DEFAULT_OVERLAY_TOP_TO_BOTTOM_ORDER.indexOf(cur_k)
      if (cur_rank !== -1 && cur_rank > ov_rank) {
        insert_idx = x
        break
      }
    }
    out.splice(insert_idx, 0, ov)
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
 * including user-adjustable z-index placement for `native_names` alongside rasters and overlays.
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

  //If `native_names` is active but not yet listed in a legacy `z_order`, default it right above rasters and below overlays
  if (!pushed_keys.has('native_names') && buckets.native_names.length > 0) {
    pushed_keys.add('native_names')
    let last_raster_idx = -1
    for (let i = 0; i < ordered_bottom_to_top.length; i++) {
      if (ordered_bottom_to_top[i].startsWith('raster:'))
        last_raster_idx = i
    }
    ordered_bottom_to_top.splice(last_raster_idx + 1, 0, 'native_names')
  }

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
    } else if (arg0_key === 'historical_borders_strokes') {
      list = buckets.historical_borders_strokes
    } else if (arg0_key === 'native_names') {
      list = buckets.native_names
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

  //4. Emit all user-ordered rasters, native names, and overlays bottom-to-top.
  //Keep standalone Atlas National Labels and Stadestér city labels as strictly separate text layers
  //directly above the higher of `stadester` and `historical_borders_strokes` (or `historical_borders`).
  let bord_idx = (buckets.historical_borders && buckets.historical_borders.length > 0)
    ? ordered_bottom_to_top.indexOf('historical_borders')
    : -1
  let stad_idx = ordered_bottom_to_top.indexOf('stadester')
  let stroke_idx = (buckets.historical_borders_strokes && buckets.historical_borders_strokes.length > 0)
    ? ordered_bottom_to_top.indexOf('historical_borders_strokes')
    : -1
  let nat_insert_after_idx = (stad_idx >= 0 || stroke_idx >= 0 || bord_idx >= 0)
    ? Math.max(stad_idx, stroke_idx, bord_idx)
    : -1
  let labels_insert_after_idx = (stad_idx >= 0 || stroke_idx >= 0) ? Math.max(stad_idx, stroke_idx) : -1
  let labels_emitted = false
  let nat_emitted = false

  for (let i = 0; i < ordered_bottom_to_top.length; i++) {
    pushBucketForKey(ordered_bottom_to_top[i])
    if (i === nat_insert_after_idx && buckets.national_labels && buckets.national_labels.length > 0) {
      for (let x = 0; x < buckets.national_labels.length; x++)
        if (buckets.national_labels[x])
          combined.push(buckets.national_labels[x])
      nat_emitted = true
    }
    if (i === labels_insert_after_idx && buckets.stadester_labels && buckets.stadester_labels.length > 0) {
      for (let x = 0; x < buckets.stadester_labels.length; x++)
        if (buckets.stadester_labels[x])
          combined.push(buckets.stadester_labels[x])
      labels_emitted = true
    }
  }
  if (!nat_emitted && buckets.national_labels && buckets.national_labels.length > 0) {
    for (let x = 0; x < buckets.national_labels.length; x++)
      if (buckets.national_labels[x])
        combined.push(buckets.national_labels[x])
  }
  if (!labels_emitted && buckets.stadester_labels && buckets.stadester_labels.length > 0) {
    for (let x = 0; x < buckets.stadester_labels.length; x++)
      if (buckets.stadester_labels[x])
        combined.push(buckets.stadester_labels[x])
  }

  //4b. Graph Overlay Statistical Regions (translucent fills, haloed borders, and region badges)
  if (buckets.statistical_regions_fills && buckets.statistical_regions_fills.length > 0) {
    for (let i = 0; i < buckets.statistical_regions_fills.length; i++)
      if (buckets.statistical_regions_fills[i])
        combined.push(buckets.statistical_regions_fills[i])
  }
  if (buckets.statistical_regions && buckets.statistical_regions.length > 0) {
    for (let i = 0; i < buckets.statistical_regions.length; i++)
      if (buckets.statistical_regions[i])
        combined.push(buckets.statistical_regions[i])
  }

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
