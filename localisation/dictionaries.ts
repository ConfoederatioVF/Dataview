import JSON5 from 'json5'
import rawEnGb from './en_gb.json5?raw'
import rawFr from './fr.json5?raw'
import rawDe from './de.json5?raw'

export type SupportedLocale = 'en-GB' | 'fr' | 'de'

export interface LocalisationConfig {
  autorun?: {
    autoBootCountdown: string
    autoBootPaused: string
    browserOff: string
    browserOn: string
    browserOpenDesc: string
    browserOpenLabel: string
    buildingBundle: string
    cleanExit: string
    confirmMenuLocked: string
    confirmQuitLocked: string
    crashDetectedOom: string
    crashDetectedUnexpected: string
    crashDetectedUnresponsive?: string
    distMissingRebuild: string
    exitedWithError: string
    heapPortInfo: string
    heapPortLabel: string
    lockedInBadge: string
    lockInCleared: string
    lockInEnabled: string
    lockInLabel: string
    lockInNoneDesc: string
    lockInSetDesc: string
    manualRestart: string
    menuControlsLine1: string
    menuControlsLine2: string
    modeDevDesc: string
    modeDevTitle: string
    modeExitDesc: string
    modeExitTitle: string
    modePreviewDesc: string
    modePreviewTitle: string
    modeRebuildDesc: string
    modeRebuildTitle: string
    orphanReclaimed?: string
    portInUseError?: string
    portInUseUnknown?: string
    portWait: string
    runningControls: string
    runningStats: string
    statusLine: string
    statusNone: string
    title: string
    unlockedBadge: string
    watchdogLabel: string
    watchdogLockedNotice: string
    watchdogOnce: string
    watchdogOnceDesc: string
    watchdogOom: string
    watchdogOomDesc: string
    watchdogPersistent: string
    watchdogPersistentDesc: string
  }
  app: {
    badge: string
    subtitle: string
    title: string
  }
  settings: {
    basemapLayer: string
    basemaps?: {
      dark: string
      light: string
      none: string
      satellite: string
      topo: string
    }
    close: string
    colourbarPosition: string
    disabled: string
    enabled: string
    exportSettings?: string
    exportSettingsTooltip?: string
    graticules?: string
    graticulesDesc?: string
    importSettings?: string
    importSettingsTooltip?: string
    language: string
    positions: {
      bottomCenter: string
      bottomLeft: string
      bottomRight: string
      topCenter: string
      topLeft: string
      topRight: string
    }
    projectionMode: string
    projections: {
      equalEarth: string
      equirectangular: string
      globe: string
      mercator: string
    }
    resetDefault?: string
    settingsExported?: string
    settingsExportFailed?: string
    settingsImported?: string
    settingsImportError?: string
    settingsReadError?: string
    theme?: string
    themes?: {
      dark: string
      light: string
    }
    title: string
    tooltips?: string
    tooltipsDesc?: string
  }
  sidebar: {
    binning: {
      downsampleGrid: string
      downsampleMethod: string
      height: string
      methodAverage: string
      methodMaximum: string
      methodMinimum: string
      methodNear: string
      off: string
      on: string
      presets: string
      width: string
    }
    folders: {
      binning: string
      customVector: string
      dataLayers: string
      description: string
      manualUpload: string
      visualisation: string
    }
    layers: {
      active: string
      all: string
      allCategories: string
      layerConfig: string
      loadingLayers: string
      noLayersFound: string
      overlayOff: string
      overlayOn: string
      reset: string
      resetAll: string
      restricted: string
      searchPlaceholder: string
      selectAll: string
      subIndicators: string
      variableSelectors: string
    }
    toolbar: {
      collapseSidebar: string
      expandSidebar: string
      info: string
      infoTooltip: string
      roles: {
        default: string
        developer: string
        lockedTooltip: string
        privileged: string
      }
      share?: string
      shareTooltip?: string
      video: string
      videoTooltip: string
    }
    upload: {
      chooseImageA: string
      chooseImageB: string
      difference: string
      differenceA?: string
      differenceB?: string
      differenceTitle?: string
      encodingFormat: string
      firstImage: string
      firstPlaceholder: string
      mode: string
      rasterTab?: string
      secondImage: string
      secondPlaceholder: string
      selectSingle: string
      single: string
      singlePlaceholder: string
      uploadedGeoPng?: string
      vectorTab?: string
    }
    vectorUpload: {
      description: string
      entitiesCount: string
      placeholder: string
      removeVector: string
      selectFile: string
      showLayer: string
      staticGeoJson: string
      temporalDynamicNote: string
      temporalNaissance: string
      title: string
    }
    visualisation: {
      absoluteBreaks: string
      absoluteBreaksDesc: string
      auto: string
      clipMax: string
      colorPalette: string
      invert: string
      legendSubtitle: string
      legendTitle: string
      linear: string
      logSigma: string
      manualMinMax: string
      manualRange: string
      max: string
      min: string
      opacity: string
      activeRasters?: string
      layerOpacity?: string
      legendOpacity?: string
      rasterOpacity?: string
      removeRaster?: string
      searchActiveRasters?: string
      selectActiveRasterHint?: string
      selectActiveRasterPlaceholder?: string
      showLegends?: string
      optional: string
      percentileBreaks: string
      pseudoLog: string
      resetDefaults: string
      scaleTransformation: string
      searchPalettes: string
      subtitlePlaceholder: string
      supportsEnter: string
    }
  }
  datePicker: {
    add10Years: string
    add100Years: string
    bookmarks: string
    close: string
    day: string
    daysInMonth: string
    jump: string
    jumpTo: string
    landmarks: string
    month: string
    monthsShort: string[]
    subtract10Years: string
    subtract100Years: string
    title: string
    yearAndEra: string
    yearPlaceholder: string
  }
  hud: {
    cancel: string
    cancelDraw: string
    clearDrawnPolygon: string
    clickToSetBreak: string
    coordinate: string
    deleteLastPoint: string
    drawClosingPrompt: string
    drawPointsPrompt: string
    drawPolygon: string
    drawStartPrompt: string
    editShapePrompt: string
    enterAbsoluteBreak: string
    finishDraw: string
    graticule: string
    hideTooltips: string
    hideUi: string
    inspect: string
    legend?: string
    legends?: string
    mapControls?: string
    mapControlsLocked?: string
    maximiseLegend?: string
    minimiseLegend?: string
    nextLegend?: string
    previousLegend?: string
    resetView: string
    resizeColourbar: string
    settings: string
    showTooltips: string
    showUi: string
    tooltips: string
    undo: string
    value: string
  }
  infoPanel: {
    activeCount: string
    activeRenderingModes: string
    bearing?: string
    closeWindow?: string
    desktop: string
    desktopControls: string
    fineTunePosition?: string
    latitude?: string
    lockPosition?: string
    longitude?: string
    mobile: string
    mobileControls: string
    navigationShortcuts: string
    noActiveMapmodes: string
    pitch?: string
    positionLockedHint?: string
    projection: string
    resetView?: string
    tilt: string
    unlockPosition?: string
    zoom?: string
  }
  mapmodes: {
    activeCount: string
    all: string
    analyticalTools: string
    borders: {
      appearance: string
      colourPicker: string
      colours: {
        black: string
        cyan: string
        green: string
        grey: string
        mauve: string
        orange: string
        red: string
        white: string
        yellow: string
      }
      fillOpacity: string
      nationalLabels?: string
      nativeNames?: string
      overlays?: string
      prefixedNationalLabels?: string
      strokeColour: string
      strokeWidth: string
      strokesAboveSettlements?: string
    }
    circles: {
      areaScale: string
      outlineStroke: string
      percentileCutoff: string
      title: string
    }
    collapse: string
    continuous: string
    country: {
      allCountries: string
      calculating: string
      clearAll: string
      isolationDesc: string
      isolationMode: string
      noCountriesFound: string
      searchPlaceholder: string
      selectedCount: string
      title: string
    }
    discrete: string
    expand: string
    haloDescription: string
    haloThicknessLabel: string
    haloThicknessUnit: string
    landwardOpacity?: string
    layerCount: string
    layerOrder?: {
      borderFills?: string
      borderStrokes?: string
      dragHint?: string
      empty?: string
      moveDown?: string
      moveUp?: string
      nativeNames?: string
      pinnedBelowOverlays?: string
      removeLayer?: string
      title?: string
      topHint?: string
    }
    layersCount: string
    loadingRaster: string
    noResults: string
    off: string
    on: string
    openSettings?: string
    overlayOff: string
    overlayOn: string
    reset: string
    seaborneOpacity?: string
    searchPlaceholder: string
    selectLayer: string
    spikes: {
      blend: string
      degradedPerformance: string
      granularity: string
      halfBlend: string
      heightScale: string
      interpolated: string
      linearScale: string
      percentileBased: string
      performanceDesc: string
      performanceWarning: string
      pureLinear: string
      purePercentile: string
      resolutionCoarse: string
      resolutionFine: string
      resolutionMax: string
      resolutionMedium: string
      resolutionStandard: string
      resolutionVeryFine: string
      scalingMode: string
      title: string
    }
    stadester: {
      bubbleSize: string
      capitalConstantColor: string
      capitalContrast: string
      capitalMarkers: string
      capitalUnderlines: string
      circleOpacity: string
      circleStyle: string
      cityLabels: string
      cityLabelSettings?: string
      colorMode: string
      constant: string
      constantColour: string
      countryColour: string
      customColour: string
      datasetVersion: string
      defaultRegionPalette: string
      fill: string
      growth: string
      growthPalette: string
      growthRate: string
      halo: string
      heuristicCulling: string
      heuristicCullingDesc?: string
      labelBackground?: string
      labelBackgroundColour?: string
      labelCollision: string
      labelFontSize?: string
      labelGuaranteedTopN?: string
      labelHalo?: string
      labelHaloColour?: string
      labelOpacity?: string
      labelPadding?: string
      labelPaddingDesc?: string
      labelStyle?: string
      largeCityContrast: string
      maxCities: string
      maxSettlements: string
      minPop: string
      minPopThreshold: string
      outline: string
      population: string
      region: string
      renderedCount: string
      selectDataset: string
      stateCapital: string
      title: string
    }
    title: string
    tools?: {
      circleSizing: string
      countryAnalysis: string
      spikeMap: string
    }
    varsCount: string
  }
  timeline: {
    ad: string
    bc: string
    closeTimeline: string
    collapseScrubber: string
    currentYear?: string
    customSpeed: string
    dayUnit?: string
    expandScrubber: string
    jumpToMilestone: string
    loadingRaster: string
    loop: string
    loopDescription: string
    monthUnit?: string
    now: string
    overlayDate?: {
      alignCentre?: string
      alignJustified?: string
      alignLeft?: string
      alignRight?: string
      appearanceTitle: string
      dateFormat?: string
      fontSize: string
      justifiedPadding?: string
      redockTimeline: string
      rightClickHint: string
      textAlignment?: string
      undockToOverlay: string
    }
    pause: string
    perSecShort?: string
    perSecond?: string
    play: string
    rasterReady: string
    rateDaysPerSec?: string
    rateKeyframesPerSec?: string
    rateMonthsPerSec?: string
    rateYearsPerSec?: string
    scheduler?: {
      addDelay?: string
      addInterval?: string
      addSegment: string
      configure: string
      daysUnit: string
      delayDuration?: string
      delayLabel?: string
      description: string
      disabled: string
      emptyTitle: string
      enabled: string
      endDate: string
      exportJson?: string
      importErrorEmpty?: string
      importErrorInvalidJson?: string
      importErrorInvalidSchema?: string
      importJson?: string
      importSuccess?: string
      importSuccessSingle?: string
      invalidRange: string
      invalidSpeed: string
      monthsUnit: string
      moveDown?: string
      moveUp?: string
      onScreenCountdown?: string
      removeSegment: string
      secondsShort?: string
      speedLabel: string
      startDate: string
      title: string
      yearsUnit: string
    }
    selectExactDate: string
    settings: string
    shortDay?: string
    shortMonth?: string
    shortYear?: string
    snap: string
    snapDescription: string
    speed: string
    speedDoubleClickHint?: string
    speedIncrementTooltip?: string
    stepBackward: string
    stepForward: string
    year: string
    yearUnit?: string
  }
  analytics: {
    activeLabel: string
    agglomerationIncludes: string
    area: string
    breakdown: string
    categories?: string
    categoryShare?: string
    categorySplitSelected: string
    clearFilter: string
    clickToInspectCity: string
    customSteepnessTooltip: string
    decreaseSteepness: string
    density: string
    dependencyRatio: string
    distributionCountry: string
    femaleCohorts: string
    filter: string
    frequencyCells: string
    global: string
    globalCategorySplit: string
    globalDistribution: string
    histogram: string
    increaseSteepness: string
    inhabitants: string
    jumpToKeyframe: string
    keyframes: string
    keyframesCount: string
    largestCities: string
    largestCitiesTitle: string
    leadingRegion: string
    linear: string
    logarithmic: string
    maleCohorts: string
    maxValue: string
    mean: string
    median: string
    minValue: string
    mostRepresented: string
    name: string
    noCategoricalRaster?: string
    noCategoryDataInArea?: string
    noRasterDesc: string
    noRasterLoaded: string
    noSettlementsRecorded: string
    oldAgeDependencyRatio: string
    oldAgeDependencyTooltip: string
    polygonCells: string
    population: string
    processingWorker: string
    pyramid: string
    pyramidTitle: string
    rankingUrbanSettlements: string
    refiningCalculations: string
    refresh: string
    resolution: string
    scope: string
    sexRatio: string
    share: string
    stdDev: string
    steepness: string
    steepnessLabel: string
    summary: string
    title: string
    top1City: string
    topN: string
    topNTotal: string
    totalCells: string
    totalLabel: string
    totalSum: string
    validCells: string
    valueRange: string
    viewPyramid: string
  }
  mobile: {
    analytics: string
    map: string
    settings: string
    sidebar: string
    timeline: string
  }
  videoExport: {
    activeIndicators: string
    advanced: string
    allCohorts: string
    clearSelection: string
    close: string
    concurrency: string
    cyclingDesc: string
    developerBadge: string
    developerTitle: string
    executionSequence: string
    export: string
    exportMode: string
    exportModes: {
      cycling: string
      sequential: string
      stationary: string
    }
    exportSubtitle: string
    exporting: string
    format: string
    framing: string
    includeOverlayGraph?: string
    reorderHelp: string
    selectAll: string
    selectCohort: string
    sequentialDesc: string
    startExport: string
    targetDestination: string
    timeRange: string
    title: string
  }
  mapPanels: {
    disambiguation?: {
      country: string
      customLayer: string
      dismiss: string
      drawnPolygon: string
      mask?: string
      polity: string
      selectEntity: string
    }
    window?: {
      backToMapmodes?: string
      bringToFront: string
      closeAll: string
      closeTab?: string
      dragToMove: string
      nextTab?: string
      openTabsCount?: string
      previousTab?: string
      resizeWindow: string
    }
    cityDetails: {
      alsoRecordedAs: string
      area: string
      areaKm2: string
      back: string
      capitalBadge: string
      capitalOf: string
      closeCityDetails: string
      collapseSources?: string
      currentYear: string
      density: string
      densityPeopleKm2: string
      estimated: string
      expandSources?: string
      historicalNames: string
      historicalPeak: string
      historicalPeakIn: string
      historicalTrajectory: string
      loadingRecords?: string
      noHistoricalRecords: string
      peoplePerKm2: string
      population: string
      settlement: string
      sources: string
      urbanSettlement: string
      year: string
    }
    historicalBorders: {
      activeAt: string
      alsoRecordedAs: string
      analyticsDrawer: string
      areaKm2: string
      back: string
      boundaryUnrecorded?: string
      boundaryUpdated: string
      calculateArea: string
      calculated: string
      calculatingArea: string
      capital: string
      cells: string
      clearPolygon?: string
      closeHistoricalDetails: string
      collapseDescription?: string
      collapseInfo?: string
      collapseInformation?: string
      collapseKeyframes?: string
      collapseSources?: string
      computing: string
      computingStats: string
      description?: string
      editPolygon?: string
      estimated: string
      expandDescription?: string
      expandInfo?: string
      expandInformation?: string
      expandKeyframes?: string
      expandSources?: string
      fullCalculator: string
      historicalEntity: string
      historicalRecords: string
      historicalTrajectory: string
      info?: string
      information?: string
      jump: string
      jumpTimelineTo: string
      keyframes: string
      mean: string
      measurementPolygon?: string
      median: string
      minMax: string
      noData: string
      noKeyframeEvents: string
      noRasterData: string
      polygonActions?: string
      rasterSum: string
      recordedKeyframe?: string
      renamedTo?: string
      sources?: string
      sovereigntyUpdated?: string
      statisticsAt: string
      stdDev: string
      sum: string
      territorial: string
      transferredTo?: string
      unrecorded: string
      validCells: string
      vertices?: string
    }
    clickInfo: {
      agriculture: string
      cohort: string
      country: string
      historicalEntity: string
      latLng: string
      perYear: string
      pop: string
      sector: string
      value: string
    }
    stadesterLegend: {
      collapseLegend: string
      displaying: string
      expandLegend: string
      fill: string
      filterRegion?: string
      filterRegionTriState?: string
      labelsActive: string
      logarithmicScale: string
      loss: string
      megacity: string
      metricGrowth: string
      metricPopulation: string
      metricRegion: string
      noLabels: string
      outline: string
      regionalCategoricalPalette: string
      settlements: string
      settlementsCount: string
      showAllRegions?: string
      small: string
      stable: string
      surge: string
    }
  }
  hollinger?: {
    aet: string
    annual: string
    categoryCount: string
    categoryUnit: string
    collapseLegend: string
    expandLegend: string
    filterClass: string
    filterClassTriState?: string
    glaciated: string
    isolateClass: string
    land: string
    landSurfaceMode: string
    metricLabel: string
    monthLabel: string
    months: {
      apr: string
      aug: string
      dec: string
      feb: string
      jan: string
      jul: string
      jun: string
      mar: string
      may: string
      nov: string
      oct: string
      sep: string
    }
    pet: string
    phaseLabel: string
    raster: string
    showAllClasses: string
    syncMonthWithTimeline: string
    vector: string
    water: string
  }
  overlayGraph?: {
    activeCharts?: string
    allTime: string
    appearance: string
    appearanceTitle: string
    applyPreset?: string
    autoTheme: string
    axisColour: string
    backgroundOpacity: string
    barOpacity: string
    borderMode: string
    bordersDefacto: string
    bordersDejure: string
    chartAreaCount?: string
    chartAreaTitle?: string
    chartCounts: string
    chartEventsTitle?: string
    chartNeContinentTitle?: string
    chartNeCount: string
    chartNeSubregionTitle?: string
    chartNeTitle: string
    chartNwContinentTitle?: string
    chartNwCount: string
    chartNwSubregionTitle?: string
    chartNwTitle: string
    chartPyramidsCount?: string
    chartPyramidsTitle?: string
    chartSeCount: string
    chartSeTitle: string
    chartSectorsCount?: string
    chartSectorsTitle?: string
    chartSwContinentTitle?: string
    chartSwCount: string
    chartSwSubregionTitle?: string
    chartSwTitle: string
    chartTileArea?: string
    chartTileCities?: string
    chartTileEconomy?: string
    chartTileEvents?: string
    chartTileGini?: string
    chartTilePopulation?: string
    chartTilePyramids?: string
    chartTileSectors?: string
    citiesUnit: string
    clipUnderlyingLabels?: string
    closeAppearance: string
    compositorWindows?: string
    constantTextColour?: string
    continentAfrica?: string
    continentAsia?: string
    continentEurope?: string
    continentNorthAmerica?: string
    continentOceania?: string
    continentSouthAmerica?: string
    copyJson?: string
    customColour: string
    customStroke: string
    detachChart?: string
    detachShort?: string
    displayAfter?: string
    dragToMergeHint?: string
    dragToMove: string
    eventBoxBgOpacity?: string
    eventBoxWidth?: string
    eventCatInventions?: string
    eventCatPolitics?: string
    eventCatSociety?: string
    exportJson?: string
    fontColour: string
    fontScale: string
    gdpUnit: string
    giniSort: string
    giniSortByGdp: string
    chartGridDragHint?: string
    chartGridOrder?: string
    giniSortByGini: string
    giniUnit: string
    graphWidth?: string
    gridColour: string
    gridlines: string
    importJson?: string
    lineWidth: string
    loadingCache: string
    lockDesc: string
    lockPosition: string
    locked: string
    logScale: string
    linearScale: string
    mergeAllShort?: string
    mergeAllWindows?: string
    mergeBottom?: string
    mergeIntoGrid?: string
    mergeLeft?: string
    mergeRight?: string
    mergeTop?: string
    militaryExcludedNote: string
    noDataAtYear: string
    openAppearance: string
    pasteJson?: string
    polityColours: string
    polityTextColour?: string
    popUnit: string
    presetCopied?: string
    presetCopyFailed?: string
    presetExported?: string
    presetImportSuccess?: string
    presetScopeBoth?: string
    presetScopeDate?: string
    presetScopeGraph?: string
    pyramidFemale?: string
    pyramidMale?: string
    regionAfrica?: string
    regionAncientNearEastAndIndia?: string
    regionEurope?: string
    regionIndia?: string
    regionPreColumbianMesoamerica?: string
    regionPreset?: string
    regionShortAfrica?: string
    regionShortAncientNearEastAndIndia?: string
    regionShortEurope?: string
    regionShortIndia?: string
    regionShortPreColumbianMesoamerica?: string
    regionShortSpringAndAutumnPeriod?: string
    regionSpringAndAutumnPeriod?: string
    regionWorld?: string
    resetAppearance: string
    resetLayout: string
    rightClickHint: string
    sectionColours?: string
    sectionGeneral?: string
    sectionLayout?: string
    sectionPresets?: string
    sectorAgriculture?: string
    sectorInformal?: string
    sectorManufacturing?: string
    sectorServices?: string
    statisticalRegionLabel?: string
    strokeColourMode: string
    textHalo: string
    timeWindow: string
    timeWindowAuto: string
    timeWindowYears: string
    title: string
    unlocked: string
    viewStatisticalRegions?: string
    closeWindow?: string
    columnsAuto?: string
    lockWindow?: string
    manageWindowPanes?: string
    mergeIntoWindow?: string
    movePaneDown?: string
    movePaneUp?: string
    newWindow?: string
    paneOrderAndSplit?: string
    removePane?: string
    sectionWindowPanes?: string
    splitIntoNewWindow?: string
    splitPaneIntoNewWindow?: string
    unlockWindow?: string
    windowColumns?: string
    windowLabel?: string
    windowPanesToggle?: string
    worldGdpTitle?: string
    worldGdpVisibility?: string
    worldIndicatorSize?: string
    worldIndicators?: string
    worldLabel?: string
    worldModeAfterYear?: string
    worldModeAlways?: string
    worldModeFirstPolities?: string
    worldModeOff?: string
    worldPopTitle?: string
    worldPopVisibility?: string
    worldPrefix?: string
    yScale: string
  }
  rsna?: {
    activeMasks?: string
    allGranularities: string
    allPolities?: string
    allSections?: string
    allShort?: string
    allSources?: string
    allTables?: string
    activeLabel?: string
    brMitchell: string
    browseTables?: string
    browserTitle?: string
    bucket: string
    bucketGroupGc: string
    bucketGroupHarmonised: string
    bucketGroupWid: string
    carriedFromYear?: string
    cities: string
    clickToExplore?: string
    compareGlobally?: string
    compareTerritories: string
    countries: string
    datasetLabel?: string
    domainLabel?: string
    envelopeLabel?: string
    exportCsv: string
    exportJson: string
    globalCollaboratory: string
    globalExplorer?: string
    granularity: string
    harmonised: string
    historicalPolity?: string
    indicator: string
    indicatorRanking?: string
    indicatorsLabel?: string
    interpolatedRange?: string
    maskSource?: string
    nationalAccountsTab?: string
    nationalJurisdiction?: string
    nextPage?: string
    noSeriesData: string
    noTablesFound?: string
    noValueAtYear?: string
    openExplorer?: string
    pageOf?: string
    prevPage?: string
    rawSource: string
    regionalFallback?: string
    regionalFallbackPopWeighted?: string
    relatedPolities?: string
    rowLabel?: string
    scopeLabel?: string
    searchCatalogPlaceholder?: string
    searchIndicator: string
    searchTablesPlaceholder?: string
    section: string
    sectionsLabel?: string
    selectTerritoryPrompt: string
    showOnMap?: string
    source: string
    subadmin: string
    table: string
    tablesIndicatorsTab?: string
    tablesLabel?: string
    temporalWindow: string
    title: string
    valueLabel?: string
    viewTables?: string
    viewTerritoriesTable?: string
    wid: string
    yearLabel?: string
  }
  sharePanel?: {
    close: string
    copied: string
    copy: string
    copyTooltip: string
    pinError: string
    publicHashDesc: string
    publicHashTab: string
    semanticDesc: string
    semanticTab: string
    title: string
    urlLabel: string
  }
  subadmin?: {
    adm0?: string
    adm0Short?: string
    adm1: string
    adm2: string
    adm3: string
    adminLevel: string
    dashed: string
    dotted: string
    endonym: string
    layerVisibility: string
    mode?: string
    parentState: string
    selectMode?: string
    solid: string
    sources: string
    unifiedOption?: string
    unifiedView: string
    zoomThreshold: string
  }
}

export let LOCALISATION_DICTIONARIES: Record<SupportedLocale, LocalisationConfig> = {
  'de': JSON5.parse(rawDe),
  'en-GB': JSON5.parse(rawEnGb),
  'fr': JSON5.parse(rawFr),
}

export let LOCALISATION_CONFIG: LocalisationConfig = LOCALISATION_DICTIONARIES['en-GB']

/**
 * Updates a localisation dictionary in-place for live hot reloading.
 *
 * @param {SupportedLocale} arg0_locale
 * @param {LocalisationConfig} arg1_dict
 */
export function updateLocalisationDictionary (
  arg0_locale: SupportedLocale,
  arg1_dict: LocalisationConfig
): void {
  //Convert from parameters
  let dict = arg1_dict
  let locale = arg0_locale

  //Guard clauses
  if (!locale || !dict)
    return

  //Function body
  LOCALISATION_DICTIONARIES[locale] = dict
  if (locale === 'en-GB')
    LOCALISATION_CONFIG = dict
}

/**
 * Formats a localized template string by replacing £1£, £2£ or £var_name£ delimiters.
 *
 * @param {string} arg0_template
 * @param {Record<string, string | number> | Array<string | number> | string | number} [arg1_params]
 * @param {Array<string | number>} [arg2_rest]
 *
 * @returns {string}
 */
export function formatLocalisedString (
  arg0_template: string,
  arg1_params?: Record<string, string | number> | Array<string | number> | string | number,
  ...arg2_rest: Array<string | number>
): string {
  //Convert from parameters
  let params = arg1_params
  let rest = arg2_rest
  let template = arg0_template

  //Declare local instance variables
  let result = template

  //Guard clauses
  if (!template)
    return ''
  if (params === undefined || params === null)
    return template

  //Function body
  if (Array.isArray(params)) {
    for (let i = 0; i < params.length; i++) {
      let placeholder = `£${i + 1}£`
      let val = String(params[i])
      result = result.split(placeholder).join(val)
    }
  } else if (typeof params === 'object') {
    let all_keys = Object.keys(params)
    for (let i = 0; i < all_keys.length; i++) {
      let key = all_keys[i]
      let placeholder = `£${key}£`
      let val = String((params as any)[key])
      result = result.split(placeholder).join(val)
    }
  } else {
    let all_values = [params, ...rest]
    for (let i = 0; i < all_values.length; i++) {
      let placeholder = `£${i + 1}£`
      let val = String(all_values[i])
      result = result.split(placeholder).join(val)
    }
  }

  //Return statement
  return result
}

export { formatLocalisedString as formatString }
