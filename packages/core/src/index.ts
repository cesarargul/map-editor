export { MapEditor, type ProcessParamValue, type ProcessRunResult, setMapLibreWorkerUrl, orderByGeometry, type LayerOrderMode, type MapEditorOptions, type SearchOptions, type SearchResponse, type EditorEvents, type MessageLevel, type PickedPoint, type ValidationScope } from './editor.js';
export { t, setLocale, getLocale, detectLocale, registerMessages, hasMessage, formatNumber, compareText, i18nEvents, SUPPORTED_LOCALES, LOCALE_NAMES, type Message, type Messages, type MessageParams, type SupportedLocale } from './i18n.js';
export * from './types.js';
export { FeatureStore, inferFields, type HistoryEntry, type StoreEvents, type NewLayerInput, Transaction } from './store/store.js';
export { Snapper, type SnapResult, type SnapQuery, lerpCoord } from './snapping/snapper.js';
export { DEFAULT_TOPOLOGY_CONFIG, normalizeTopologyConfig, layersConnect, setLayersConnect, hasNoTopology, topologyRule, type TopologyConfig } from './topology/config.js';
export { DEFAULT_SNAP_CONFIG, ALL_SNAP_TYPES, normalizeSnapConfig, resolveTargets, type SnapConfig, type SnapType, type SnapTargetOptions } from './snapping/config.js';
export * from './geom/coords.js';
export * from './geom/vertex-info.js';
export { KNOWN_CRS, registerCrs, resolveCrs, normalizeCrsCode, transformGeometry, transformPosition, isCrsKnown, epsgNumber, guessCrs, wktForCrs } from './crs/crs.js';
export {
  readFiles,
  writeLayer,
  readGeoJsonObject,
  defaultExportFormat,
  memorySource,
  setXmlParser,
  configureSqlJs,
  SUPPORTED_EXTENSIONS,
  EXPORT_FORMATS,
  type ReadResult,
  type InputFile,
  type ImportedLayer,
  type ImportedFeature,
  type ExportOptions,
  type ExportResult,
  type ExportScope,
  type IoConfig,
} from './io/index.js';
export { defaultBasemaps, rasterStyle, ignWmts, type BasemapDef, type RasterBasemapLayer } from './map/basemaps.js';
export { IndexedDbSessionStorage, MemorySessionStorage, isValidView, type SessionStorage, type SavedSession, type SavedView, type SessionSummary, type AutosaveOptions } from './persistence/autosave.js';
export { installDropZone, downloadBlob, filesFromDataTransfer, type DropZoneOptions } from './util/dropzone.js';
export { Emitter } from './util/emitter.js';
export type { ToolId, Tool, ToolContext, ToolPointerEvent, EditState, SnapRequest, ToolInput, SharedVertex, SharedEdge } from './tools/tool.js';
export { COMMANDS, mergeFeatures, reverseLine, reverseLineGeometry, requireEditableSelection, type CommandId, type CommandContext, type CommandState, type EditCommand } from './edit/commands.js';
export { isEmptyOps, type EditOps } from './edit/ops.js';
export * from './quality/types.js';
export { checkGeometry, applyFix, type GeometryIssue, type CheckContext, type FixContext } from './quality/rules.js';
export { Validator, checkFeature, sameGeometry, type ValidationTarget, type FeatureSource } from './quality/validator.js';
export { issuesToCsv, issuesToGeoJson, type IssueReportRow } from './quality/report.js';
export { traceNetwork, type NetworkRef, type NetworkOptions } from './topology/network.js';
export { checkTopology, applyTopoFix, insertNodeAt, type TopologySource, type TopoFix, type TopoFinding, type TopoCheckOptions } from './quality/topology.js';
export { PART_COLOR, SELECTED_COLOR } from './map/renderer.js';
export {
  DEFAULT_LABEL,
  LABEL_FONTS,
  LABEL_FUNCTIONS,
  LabelTemplateError,
  evaluateLabel,
  fieldRef,
  labelExpression,
  labelFields,
  labelFontStack,
  labelLayers,
  labelTemplateError,
  normalizeLabel,
  type LabelFont,
  type LabelJustify,
  type LabelLinePlacement,
  type LabelPosition,
  type LabelStyle,
} from './map/labels.js';
export {
  PALETTES,
  RAMPS,
  OTHER_COLOR,
  MAX_CLASSES,
  valueKey,
  distinctValues,
  numericValues,
  rampColors,
  categoriesStyle,
  rangeBreaks,
  rangesStyle,
  classIndex,
  thematicColor,
  classCounts,
  thematicExpression,
  type ThematicStyle,
  type CategoryStyle,
  type RangeStyle,
  type CategoryClass,
  type RangeClass,
  type RangeMethod,
  type RampName,
} from './map/thematic.js';
export { SCALE_PRESETS, hasScaleRange, inScaleRange, normalizeScaleRange, parseScale, roundScale, scaleForZoom, zoomForScale, zoomRangeFor, type ScaleRange } from './map/scale.js';
export { ContinueLineTool, continuedGeometry } from './tools/continue-line.js';
export { SplitLineTool } from './tools/split-line.js';
export { TransformTool, transformGeometry2D, type TransformMode } from './tools/transform.js';
export { splitLine } from './edit/split.js';
export { nearestOnLine, activeLayerAvailability, type LineHit } from './tools/common.js';
export { CutPolygonTool } from './tools/cut-polygon.js';
export { cutPolygon } from './edit/cut.js';
export { mergeGeometries, mergeLines, mergePolygons, mergePoints } from './edit/merge.js';
export { MeasureTool } from './tools/measure.js';
export { normalizeText, searchRows, sortRows, intersectsBounds, coerceValue, computeFieldValue, type SortDir, type FieldCalcSource } from './table.js';
export { measurePath, areaM2, ringAreaM2, lengthOf, formatLength, formatArea, type PathMeasure } from './geom/measure.js';
export { planPaste, mapProperties, acceptsGeometry, foldName, type ClipboardData, type PastePlan } from './edit/clipboard.js';
export { azimuth, destination } from './geom/geodesy.js';
export { offsetLine, offsetLineCoords } from './edit/offset.js';
export { bufferGeometry, bufferDissolved } from './edit/buffer.js';
export { centerline, type CenterlineOptions } from './edit/centerline.js';
export {
  CadError,
  orthogonalize,
  filletCoords,
  simplifyGeometry,
  densifyGeometry,
  vertexCount,
  mirrorGeometry,
  mercatorOffset,
  rectangleFrom,
  circleRing,
  pointsAlong,
  pointAtDistance,
  extendLine,
  lineCuts,
  sliceLine,
  trimLine,
  type PointsAlongOptions,
} from './edit/cad.js';
export { parseWmsCapabilities, flattenWmsLayers, webMercatorCode, capabilitiesUrl, type WmsCapabilities, type WmsLayer, type WmsStyle, type WmsVersion } from './wms/capabilities.js';
export { catalogServiceId, foldText, searchCatalog, wmsCatalogLayers, wmtsCatalogLayers, type CatalogHit, type CatalogLayer, type CatalogService, type ServiceCatalog } from './catalog.js';
export { wmsDefaultFormat, wmsLayerDef, wmtsLayerDef } from './wms/layer-def.js';
export { alternativeInfoFormats, chooseInfoFormat, isInfoFormatError, orderInfoFormats, parseFeatureInfo, wmsFeatureInfoUrl, wmtsFeatureInfoUrl, type FeatureInfoResult } from './wms/feature-info.js';
export { wmsTileUrl, wmtsTileUrl, rasterTileUrl, proxiedUrl, type RasterLayerInfo, type WmsRasterInfo, type WmtsRasterInfo } from './wms/source.js';
export {
  parseWmtsCapabilities,
  mercatorGrid,
  layerMercatorGrid,
  wmtsTemplate,
  wmtsInfoTemplate,
  wmtsCapabilitiesUrl,
  crsCode,
  type WmtsCapabilities,
  type WmtsLayer,
  type WmtsStyle,
  type WmtsTileMatrixSet,
  type WmtsMercatorGrid,
} from './wmts/capabilities.js';
export { readOgcService, readOgcItems, serviceBaseUrl, SaveError, type OgcService, type OgcCollection, type ItemsOptions, type JsonFetcher, type OgcTransaction, type OgcTransactionResult } from './ogc/features.js';
export {
  PostgisConnectorClient,
  ConnectorError,
  connectorDownloads,
  detectOs,
  versionBefore,
  DEFAULT_CONNECTOR_URL,
  CONNECTOR_MIN_VERSION,
  CONNECTOR_RELEASES_URL,
  type ConnectorStatus,
  type ConnectorConnection,
  type ConnectorDownload,
  type ConnectorOs,
} from './postgis/connector.js';
export {
  catastroErrorText,
  isCatastroUrl,
  normalizeRc,
  parcelRc,
  rcAtPointUrl,
  rcNearPointUrl,
  propertyDataUrl,
  facadePhotoUrl,
  sedeFichaUrl,
  sedeMapUrl,
  parcelWfsUrl,
  buildingWfsUrl,
  parseRcAtPoint,
  parsePropertyData,
  parseBuildings,
  parseParcel,
  type CatastroInfo,
  type CatastroCandidate,
  type CatastroProperty,
  type CatastroBuilding,
  type CatastroUnit,
  type CatastroCrop,
} from './catastro/catastro.js';
export {
  parseCoordinates,
  parseCadastralReference,
  parseCartociudadCandidates,
  parseCartociudadFind,
  parseNominatim,
  parseWkt,
  cartociudadCandidatesUrl,
  cartociudadFindUrl,
  nominatimSearchUrl,
  SEARCH_PROVIDERS,
  CARTOCIUDAD_URL,
  NOMINATIM_URL,
  type SearchProvider,
  type SearchSource,
  type SearchResult,
} from './search/search.js';
export { DEFAULT_VIEW3D, DEFAULT_TERRAIN_URL, normalizeView3DSettings, type View3DSettings } from './view3d/view3d.js';
export { buildDrops, buildLayerMesh, buildScene, layersWith3D, meshIsEmpty, minZ, toRgba, type BinaryDrops, type BinaryPaths, type BinaryPoints, type LayerMesh3D, type MeshOptions, type Scene, type SceneOptions } from './view3d/scene.js';
export {
  ProcessCancelled,
  bufferLayer,
  clipLineToPolygon,
  combineFields,
  convexHullLayer,
  differenceLayer,
  dissolveLayer,
  eliminatePolygons,
  intersectLayers,
  maskLayer,
  singleParts,
  symDifferenceLayers,
  unionLayers,
  type BufferOptions,
  type EliminateMode,
  type EndCapStyle,
  type JoinStyle,
  type ProcessContext,
  type ProcessFeature,
  type ProcessLayer,
  type ProcessOutput,
} from './processing/geoprocessing.js';
export * as processing from './processing/public.js';
export {
  ALGORITHMS,
  PROCESS_GROUPS,
  algorithmDescription,
  algorithmTitle,
  getAlgorithm,
  groupTitle,
  optionLabel,
  paramLabel,
  type AlgorithmDef,
  type AlgorithmResult,
  type ParamDef,
  type ParamType,
  type ProcessGroup,
  type SelectionMethod,
} from './processing/algorithms.js';
export type { ProcessReport } from './processing/analysis.js';
export { computeStats, type StatId } from './processing/stats.js';
export { PREDICATES, type Predicate, type Family } from './processing/geom.js';
export { DEFAULT_GPS_SETTINGS, accuracyCircle, averageFixes, fixPosition, normalizeGpsSettings, shouldRecord, toGpsFix, type GpsFix, type GpsSettings, type GpsState, type GpsStatus } from './gps/gps.js';
export { DEFAULT_PHOTO_SETTINGS, PHOTO_MIN_QUALITY, PHOTO_SIZES, normalizePhotoSettings, type PhotoFormat, type PhotoSettings, IMAGE_EXTENSIONS, IndexedDbPhotoStorage, MemoryPhotoStorage, PHOTO_DIR, PHOTO_FIELD, PHOTO_MAX_SIZE, exportPhotoPath, formatPhotoList, isImageFile, newPhotoName, parsePhotoList, photoName, preparePhoto, type PhotoStorage } from './photos/photos.js';
export { AssistantSession, assistantSystemPrompt, toolLabel, type AssistantActivity, type AssistantSessionOptions, type ChatEntry, type ToolStatus } from './ai/session.js';
export { ASSISTANT_TOOLS, getAssistantTool, resolveLayer, ToolError, type AssistantHost, type AssistantTool, type ToolContext as AssistantToolContext, type ToolOutcome, type ToolDownload, type AssistantEditor } from './ai/tools.js';
export { assistantHost } from './ai/host.js';
export { audioToWav, detectDictationEnv, dictatedValues, fieldExamples, IndexedDbDictationQueue, MemoryDictationQueue, modelHearsAudio, planDictation, runDictation, transcribeModelFor, transcribeSpeech, type DictationContext, type DictationEnv, type DictationMethod, type DictationPlan, type DictationQueue, type DictationResult, type DictationTarget, type PendingDictation } from './ai/dictation.js';
export { DEFAULT_CONFIRM_ABOVE, PROVIDER_PRESETS, createProvider, defaultAssistantSettings, getPreset, isAssistantConfigured, upgradeAssistantSettings, type ProviderPreset } from './ai/providers.js';
export { ProviderError, type AssistantSettings, type AssistantTurn, type ChatProvider, type Conversation, type ConversationOptions, type DictationMode, type JsonSchema, type ModelInfo, type ProviderKind, type SendOptions, type StopReason, type ToolCall, type ToolResult, type TokenUsage, type ToolSpec, type TurnInput } from './ai/types.js';
export { pixelToLngLat, lngLatToPixel, type CaptureGrid, type CaptureView, type MapCapture } from './map/capture.js';
export { maskToPolygon, type MaskPolygon, type MaskPolygonOptions, type SegmentMask } from './segment/mask.js';
export { transformersSegmenter, SEGMENT_MODEL, TRANSFORMERS_URL, type PreparedImage, type SegmentConfig, type SegmentImage, type SegmentPoint, type Segmenter } from './segment/segmenter.js';
export type { SegmentOptions, SegmentResult } from './segment/types.js';
export { compileWhere, WhereError } from './expr/where.js';
export { localTerrainStorage, memoryTerrainStorage, normalizeTerrainConfig, normalizeTerrainConfigs, TERRAIN_CONFIGS_KEY, TERRAIN_FALLBACKS, type TerrainConfig, type TerrainConfigStorage, type TerrainFallback, type TerrainRow } from './elevation/configs.js';
export { IgnMdtSource, TerrainTilesSource, chainSources, IGN_WCS, type ElevationSource, type Fetcher, type MdtSource, type RgbaImage } from './elevation/sources.js';
export { Tin, type TinInput, type TinOptions, type TinStats } from './elevation/tin.js';
export { drapeGeometries, type DrapeOptions, type DrapeResult, type DrapeTarget } from './elevation/drape.js';
export type { DrapeRunResult } from './elevation/run.js';
export { parseAsc, sampleGrid, type HeightGrid } from './elevation/grid.js';
export { Dem, buildPyramid, demHeight, demSource, gridBounds, gridRange, cellMeters, type DemInfo } from './elevation/dem.js';
export { demTileHeights, baseTileHeights, encodeTerrarium, decodeHeight, hillshade, tileBounds, zoomForCell, pixelMeters } from './elevation/dem-tiles.js';
export { IndexedDbDemStorage, type DemStorage } from './elevation/dem-manager.js';
export { readDem, isDemFile, DEM_EXTENSIONS, DEM_MAX_CELLS, type DemFile, type ReadDem } from './io/raster.js';
