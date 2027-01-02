/**
 * Overlay Graph configuration loader with live Vite HMR hot-reload support.
 *
 * @module core/framework/config/overlay_graph
 */

import { useEffect, useState } from 'react'
import JSON5 from 'json5'
import rawOverlayGraphConfig from '../../../common/overlay_graph/overlay_graph.json5?raw'
import rawRegionalPresetsConfig from '../../../common/overlay_graph/regional_presets.json5?raw'
import { onConfigUpdate } from './config_hot_reload'
import type {
  OverlayGraphAppearanceConfig,
  OverlayGraphBorderMode,
  OverlayGraphChartOrder,
  OverlayGraphCountsConfig,
  OverlayGraphRegionPresetId,
} from '@framework/geopng/types'

export interface OverlayGraphRegionSubregionConfig {
  adm1Ids?: string[]
  colour: string
  excludeAdm1Ids?: string[]
  id: string
  name: string
  neCountries?: string[]
}

export interface OverlayGraphRegionPresetConfig {
  extraTimelineSegments?: OverlayGraphPrebakeSegment[]
  focalEra?: [number, number]
  id: OverlayGraphRegionPresetId
  includeAtlasKeyframesRange?: [number, number]
  isWorld?: boolean
  labelKey: string
  name: string
  shortLabelKey: string
  shortName: string
  subregions?: OverlayGraphRegionSubregionConfig[]
}

export interface OverlayGraphRegionalPresetsStaticConfig {
  presets: OverlayGraphRegionPresetConfig[]
}

export interface OverlayGraphColourPreset {
  hex: string
  key: string
}

export interface OverlayGraphContinentConfig {
  colour: string
  id: string
  name: string
}

export interface OverlayGraphLayoutDefaults {
  bottomOffset: number
  bottomOffsetCollapsed: number
  height: number
  leftOffset: number
  maxHeight: number
  maxWidth: number
  minHeight: number
  minWidth: number
  width: number
}

export interface OverlayGraphPrebakeSegment {
  citiesOnly?: boolean
  end: number
  start: number
  step: number
}

export interface OverlayGraphPrebakeConfig {
  defaultStadesterDataset: string
  lodLevel: number
  maxCitiesPerYear: number
  minPolityGdp: number
  minPolityPop: number
  rasterLayers: {
    gdp: string
    gini: string
    population: string
  }
  timelineSegments: OverlayGraphPrebakeSegment[]
}

export interface OverlayGraphStaticConfig {
  colourPresets: OverlayGraphColourPreset[]
  continents?: OverlayGraphContinentConfig[]
  defaultAppearance: OverlayGraphAppearanceConfig
  defaultBorderMode: OverlayGraphBorderMode
  defaultChartOrder?: OverlayGraphChartOrder
  defaultCounts: OverlayGraphCountsConfig & {
    maxCount: number
    minCount: number
  }
  defaultEventBoxWidthPx?: number
  defaultLayout: OverlayGraphLayoutDefaults
  defaultRegionPreset?: OverlayGraphRegionPresetId
  eventCategoryColours?: {
    inventions: string
    politics: string
    society: string
  }
  prebake: OverlayGraphPrebakeConfig
  sectorColours?: {
    agriculture: string
    informal_labour: string
    manufacturing: string
    services: string
  }
}

export let OVERLAY_GRAPH_CONFIG: OverlayGraphStaticConfig = JSON5.parse(rawOverlayGraphConfig)
export let OVERLAY_GRAPH_REGIONAL_PRESETS: OverlayGraphRegionPresetConfig[] =
  (JSON5.parse(rawRegionalPresetsConfig) as OverlayGraphRegionalPresetsStaticConfig).presets || []

//Keep in-place object & array references synchronised on hot reload
onConfigUpdate('overlay_graph', (arg0_next_config) => {
  if (arg0_next_config && typeof arg0_next_config === 'object')
    Object.assign(OVERLAY_GRAPH_CONFIG, arg0_next_config)
})

onConfigUpdate('regional_presets', (arg0_next_config) => {
  if (arg0_next_config && Array.isArray(arg0_next_config.presets)) {
    OVERLAY_GRAPH_REGIONAL_PRESETS.length = 0
    for (let i = 0; i < arg0_next_config.presets.length; i++)
      OVERLAY_GRAPH_REGIONAL_PRESETS.push(arg0_next_config.presets[i])
  }
})


/**
 * Hook to reactively consume OVERLAY_GRAPH_CONFIG with hot reloading support.
 *
 * @returns {OverlayGraphStaticConfig}
 */
export function useOverlayGraphConfig (): OverlayGraphStaticConfig {
  //Declare local instance variables
  let [config, set_config] = useState<OverlayGraphStaticConfig>(OVERLAY_GRAPH_CONFIG)

  //Function body
  useEffect(() => {
    let unsubscribe = onConfigUpdate('overlay_graph', (arg0_next_config) => {
      if (arg0_next_config && typeof arg0_next_config === 'object') {
        Object.assign(OVERLAY_GRAPH_CONFIG, arg0_next_config)
        set_config({ ...OVERLAY_GRAPH_CONFIG })
      }
    })

    //Return statement
    return () => {
      unsubscribe()
    }
  }, [])

  //Return statement
  return config
}


/**
 * Hook to reactively consume OVERLAY_GRAPH_REGIONAL_PRESETS with live hot reloading support.
 *
 * @returns {OverlayGraphRegionPresetConfig[]}
 */
export function useOverlayGraphRegionalPresets (): OverlayGraphRegionPresetConfig[] {
  //Declare local instance variables
  let [presets, set_presets] = useState<OverlayGraphRegionPresetConfig[]>(() => [...OVERLAY_GRAPH_REGIONAL_PRESETS])

  //Function body
  useEffect(() => {
    let unsubscribe = onConfigUpdate('regional_presets', (arg0_next_config) => {
      if (arg0_next_config && Array.isArray(arg0_next_config.presets)) {
        OVERLAY_GRAPH_REGIONAL_PRESETS.length = 0
        for (let i = 0; i < arg0_next_config.presets.length; i++)
          OVERLAY_GRAPH_REGIONAL_PRESETS.push(arg0_next_config.presets[i])
        set_presets([...OVERLAY_GRAPH_REGIONAL_PRESETS])
      }
    })

    //Return statement
    return () => {
      unsubscribe()
    }
  }, [])

  //Return statement
  return presets
}
