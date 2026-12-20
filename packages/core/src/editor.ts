import type { Feature, Geometry, MultiPolygon, Polygon, Position } from 'geojson';
import * as maplibregl from 'maplibre-gl';
import { type Map as MlMap, type MapMouseEvent, type MapOptions, type MapTouchEvent, type StyleSpecification } from 'maplibre-gl';
import { transformPosition } from './crs/crs.js';
import { bbox, getSegments, linearParts, getVertex, getVertices, inferGeometryKind, insertVertex, removeVertex, resolveGeometryZ, setVertex, translateMercator } from './geom/coords.js';
import JSZip from 'jszip';
import { memorySource, prjFor, readFiles, sanitizeFileName, writeLayer, type ExportOptions, type ExportResult, type InputFile, type IoConfig } from './io/index.js';
import { BASEMAP_PREFIX, defaultBasemaps, rasterStyle, type BasemapDef } from './map/basemaps.js';
import { FID, OVERLAY_SOURCE, Renderer, SELECTED_COLOR, sourceId, toRenderFeature } from './map/renderer.js';
import { Autosaver, IndexedDbSessionStorage, isValidView, summarize, type AutosaveOptions, type SavedSession, type SavedView, type SessionSummary } from './persistence/autosave.js';
import { normalizeSnapConfig, type SnapConfig } from './snapping/config.js';
import { layersConnect, type TopologyConfig } from './topology/config.js';
import { traceNetwork } from './topology/network.js';
import { SelectNetworkTool } from './tools/select-network.js';
import { applyNodeInserts, pointNode, segmentNodes, type NodeInsert, type NodeSegment } from './topology/noding.js';
import { lerpCoord, Snapper, type SnapResult } from './snapping/snapper.js';
import { COMMANDS, type CommandContext, type CommandId, type CommandState } from './edit/commands.js';
import { isEmptyOps, type EditOps } from './edit/ops.js';
import { acceptsGeometry, foldName, mapProperties, planPaste, type ClipboardData, type PastePlan } from './edit/clipboard.js';
import { bufferDissolved, bufferGeometry } from './edit/buffer.js';
import { eliminatePolygons, ProcessCancelled, type EliminateMode, type ProcessContext, type ProcessLayer } from './processing/geoprocessing.js';
import { algorithmTitle, getAlgorithm, paramLabel, type AlgorithmResult, type ParamDef, type SelectionMethod } from './processing/algorithms.js';
import type { ProcessReport } from './processing/analysis.js';
import { familyOf } from './processing/geom.js';
import { resolveCrs } from './crs/crs.js';
import { centerline } from './edit/centerline.js';
import { mergePolygons } from './edit/merge.js';
import { mercatorScale, offsetLine } from './edit/offset.js';
import { azimuth, destination } from './geom/geodesy.js';
import { CadError, constrainAngle, densifyGeometry, mercatorOffset, orthogonalize, perpendicularFoot, pointsAlong, projectOnRay, rayHitsSegment, segmentAngle, simplifyGeometry, vertexCount } from './edit/cad.js';
import { CircleTool, ExtendLineTool, FilletTool, MirrorTool, RectangleTool, TrimLineTool } from './tools/cad-tools.js';
import { capabilitiesUrl, parseWmsCapabilities, type WmsCapabilities } from './wms/capabilities.js';
import { readOgcItems, readOgcService, SaveError, type OgcCollection, type OgcService, type OgcTransaction, type OgcTransactionResult } from './ogc/features.js';
import { readGeoJsonObject } from './io/index.js';
import { localTerrainStorage, normalizeTerrainConfig, normalizeTerrainConfigs, normalizeTerrainRow, terrainConfigsToJson, type TerrainConfig, type TerrainConfigStorage, type TerrainFallback, type TerrainRow } from './elevation/configs.js';
import { IgnMdtSource, TerrainTilesSource, type ElevationSource, type Fetcher, type MdtSource } from './elevation/sources.js';
import { findLayerByName, matchWhere, runDrape, type DrapeHost, type DrapeRunResult, type DrapeSurface } from './elevation/run.js';
import { WhereError } from './expr/where.js';
import { proxiedUrl, rasterTileUrl, type RasterLayerInfo, type WmsRasterInfo, type WmtsRasterInfo } from './wms/source.js';
import { parseWmtsCapabilities, wmtsCapabilitiesUrl, type WmtsCapabilities } from './wmts/capabilities.js';
import { clone, uid } from './util/id.js';
import { issuesToCsv, issuesToGeoJson } from './quality/report.js';
import { normalizeValidationConfig, RULE_INFO, type ValidationConfig, type ValidationIssue, type ValidationSummary } from './quality/types.js';
import { checkFeature, Validator, type ValidationTarget } from './quality/validator.js';
import { applyTopoFix, type TopoFix } from './quality/topology.js';
import { applyPolygonChoice } from './quality/polygons.js';
import { areaM2, formatArea, formatLength } from './geom/measure.js';
import { FeatureStore, type StoreEvents, type Transaction } from './store/store.js';
import { ContinueLineTool } from './tools/continue-line.js';
import { CutPolygonTool } from './tools/cut-polygon.js';
import { DrawTool } from './tools/draw.js';
import { IndexedDbPhotoStorage, MemoryPhotoStorage, PHOTO_DIR, PHOTO_FIELD, exportPhotoPath, normalizePhotoSettings, type PhotoSettings, formatPhotoList, imageMimeType, newPhotoName, parsePhotoList, photoName, preparePhoto, type PhotoStorage } from './photos/photos.js';
import { DEFAULT_GPS_SETTINGS, accuracyCircle, averageFixes, fixPosition, normalizeGpsSettings, shouldRecord, toGpsFix, type GpsFix, type GpsSettings, type GpsState, type GpsStatus } from './gps/gps.js';
import { MeasureTool } from './tools/measure.js';
import { InfoTool } from './tools/info.js';
import { alternativeInfoFormats, isInfoFormatError, parseFeatureInfo, wmsFeatureInfoUrl, wmtsFeatureInfoUrl, type FeatureInfoResult } from './wms/feature-info.js';
import { buildingWfsUrl, catastroErrorText, facadePhotoUrl, isCatastroUrl, parcelRc, parcelWfsUrl, parseBuildings, parseParcel, parsePropertyData, parseRcAtPoint, propertyDataUrl, rcAtPointUrl, rcNearPointUrl, sedeFichaUrl, sedeMapUrl, type CatastroInfo } from './catastro/catastro.js';
import { SplitLineTool } from './tools/split-line.js';
import { TransformTool } from './tools/transform.js';
import { MoveTool } from './tools/move.js';
import { SelectTool, samePath, sameRef } from './tools/select.js';
import type { EditState, SharedEdge, SharedVertex, Tool, ToolContext, ToolId, ToolPointerEvent } from './tools/tool.js';
import { LABEL_FONTS, normalizeLabel, type LabelFont, type LabelStyle } from './map/labels.js';
import { inScaleRange, normalizeScaleRange, roundScale, scaleForZoom, zoomForScale, type ScaleRange } from './map/scale.js';
import { categoriesStyle, distinctValues, numericValues, rangesStyle, type RampName, type RangeMethod } from './map/thematic.js';
import type { EditorFeature, FeatureRef, FieldDef, GeometryKind, LayerGroup, LayerInfo, LayerStyle, Projector, ScreenPoint } from './types.js';
import { downloadBlob } from './util/dropzone.js';
import { Emitter } from './util/emitter.js';
import { tr, type CoreKey } from './messages/index.js';
import { formatNumber, getLocale, i18nEvents } from './i18n.js';
import { computeFieldValue, type FieldCalcSource } from './table.js';
import { buildDrops, buildLayerMesh, buildScene, layersWith3D, minZ, type BinaryDrops, type LayerMesh3D } from './view3d/scene.js';
import { captureImage, captureMap, lngLatToPixel, pixelToLngLat, waitIdle, type CaptureGrid, type CaptureView, type MapCapture } from './map/capture.js';
import { maskToPolygon } from './segment/mask.js';
import { transformersSegmenter, type PreparedImage, type SegmentConfig, type Segmenter } from './segment/segmenter.js';
import type { SegmentOptions, SegmentResult } from './segment/types.js';
import { SegmentTool } from './tools/segment.js';
import { normalizeView3DSettings, TERRAIN_SOURCE, View3D, type View3DSettings } from './view3d/view3d.js';
import { DemManager, IndexedDbDemStorage, type DemStorage } from './elevation/dem-manager.js';
import { cellMeters, demSource, gridBounds, gridRange, type DemInfo } from './elevation/dem.js';
import { DEM_MAX_CELLS, isDemFile, readDem, type DemFile } from './io/raster.js';
import { CARTOCIUDAD_URL, cartociudadCandidatesUrl, cartociudadFindUrl, geometryBbox, NOMINATIM_URL, parseCadastralReference, parseCartociudadCandidates, parseCartociudadFind, parseCoordinates, parseNominatim, nominatimSearchUrl, representativePoint, SEARCH_PROVIDERS, type SearchProvider, type SearchResult } from './search/search.js';

/** Colocación de las capas cargadas: por tipo de geometría o en el orden de carga. */
export type LayerOrderMode = 'geometry' | 'load';

/** Altura de cada tipo de geometría en el orden automático (las de mayor valor, encima). */
const ORDER_RANK: Record<GeometryKind, number> = { Polygon: 0, Mixed: 1, LineString: 2, Point: 3 };

/**
 * Orden de dibujo tras añadir capas (la primera, abajo). Cada capa nueva se coloca encima de la más
 * alta que ya hay de su tipo o de uno inferior (polígonos < mixtas < líneas < puntos), sin mover el
 * resto: si se han reordenado a mano, se respeta.
 */
export function orderByGeometry(layers: ReadonlyArray<Pick<LayerInfo, 'id' | 'geometryKind'>>, added: readonly string[]): string[] {
  const fresh = new Set(added);
  const kind = new Map(layers.map((l) => [l.id, l.geometryKind]));
  const order = layers.filter((l) => !fresh.has(l.id)).map((l) => l.id);
  for (const id of added) {
    const k = kind.get(id);
    if (!k) continue;
    let at = 0;
    order.forEach((o, i) => {
      if (ORDER_RANK[kind.get(o)!] <= ORDER_RANK[k]) at = i + 1;
    });
    order.splice(at, 0, id);
  }
  return order;
}

export interface MapEditorOptions {
  container: HTMLElement | string;
  /** Mapa base inicial (por defecto `osm`). */
  basemap?: string;
  /** Lista de mapas base (por defecto OSM, OpenFreeMap y los del IGN). */
  basemaps?: BasemapDef[];
  /** URL de teselas OSM (para producción, usar un proveedor propio). */
  osmTileUrl?: string;
  center?: [number, number];
  zoom?: number;
  snapping?: Partial<SnapConfig>;
  /** Tolerancias y reglas de la validación de geometrías. */
  validation?: Partial<ValidationConfig>;
  /** Autoguardado en IndexedDB. `false` para desactivarlo. */
  autosave?: AutosaveOptions | false;
  /**
   * Fotos de las entidades: campo con sus rutas (`fotos`), lado mayor al guardarlas (2048 px; 0 para
   * guardarlas tal cual), formato (`webp` por defecto, o `jpeg`), calidad (0,85) y dónde se guardan (por defecto
   * IndexedDB, con la clave del autoguardado).
   */
  photos?: { field?: string; maxSize?: number; format?: PhotoSettings['format']; quality?: number; storage?: PhotoStorage };
  io?: IoConfig;
  /** Qué capas se pueden seleccionar con clic: todas las visibles o solo la activa. */
  selectionScope?: 'visible' | 'active';
  /** Atajos de teclado sobre el contenedor del mapa. */
  keyboard?: boolean;
  /** Opciones adicionales para `new maplibregl.Map`. */
  mapOptions?: Partial<MapOptions>;
  /**
   * Proxy para servicios WMS que no permiten CORS (p. ej. el Cloudflare Worker de `proxy/`). Recibe
   * la URL de destino en el parámetro `url` y añade a ella el resto de parámetros.
   */
  wmsProxy?: string;
  /** Cuándo usar el proxy: `auto` (si la conexión directa falla; por defecto), `always` o `never`. */
  wmsProxyMode?: 'auto' | 'always' | 'never';
  /**
   * Dónde se colocan las capas cargadas (ficheros, colecciones OGC, tablas PostGIS): `geometry` (por
   * defecto) pone los polígonos abajo, encima las mixtas y las líneas, y arriba los puntos; `load`, en
   * el orden de carga (la última, arriba). No mueve las capas que ya estaban.
   */
  layerOrder?: LayerOrderMode;
  /** Buscador de lugares: servicios que consulta (por defecto los tres) y sus direcciones. */
  search?: SearchOptions;
  /** Vista 3D: relieve, exageración, líneas verticales y teselas de elevación. */
  view3d?: Partial<View3DSettings>;
  /** GPS: seguir la posición, precisión máxima, promedio, distancia al grabar, altitud como Z y formulario de atributos. */
  gps?: Partial<GpsSettings>;
  /**
   * URL del worker de MapLibre (`maplibre-gl/dist/maplibre-gl-worker.mjs`). Necesaria cuando la
   * aplicación empaqueta MapLibre con un bundler (Vite, Angular CLI, webpack…).
   */
  workerUrl?: string;
  /**
   * Servidor de glifos para las etiquetas (plantilla con `{fontstack}` y `{range}`). Por defecto no hay:
   * el texto se dibuja con las fuentes del dispositivo. Los mapas base con estilo propio usan el suyo.
   */
  glyphs?: string;
  /** Tipografías que se pueden elegir para las etiquetas (por defecto, `LABEL_FONTS`). */
  labelFonts?: LabelFont[];
  /** Recorte de objetos de la imagen de fondo (modelo tipo SAM que se descarga la primera vez). */
  segment?: SegmentConfig;
  /**
   * Dónde se guardan las configuraciones de terreno de «Subir a cota» (por defecto, `localStorage`
   * con la clave `map-editor:terrain-configs`).
   */
  terrainConfigs?: TerrainConfigStorage;
}

/**
 * Valor de un parámetro de `runProcess`: una capa es su id (o `{ layer, selectedOnly }` para usar
 * solo lo seleccionado); una extensión, `'view'` (la vista del mapa), el id de una capa o
 * [oeste, sur, este, norte] en lon/lat; el resto, número, texto, booleano o lista.
 */
export type ProcessParamValue = string | number | boolean | null | undefined | string[] | TerrainRow[] | { layer: string; selectedOnly?: boolean } | Array<string | { layer: string; selectedOnly?: boolean }> | [number, number, number, number];

/** Resultado de `runProcess`. */
export type ProcessRunResult =
  | { kind: 'layers'; layers: LayerInfo[]; count: number }
  | { kind: 'selection'; count: number }
  | { kind: 'report'; report: ProcessReport; title: string }
  | { kind: 'edit'; layer: LayerInfo; count: number; left: number }
  | DrapeRunResult;

/** Configura la URL del worker de MapLibre para todos los mapas de la página. */
export function setMapLibreWorkerUrl(url: string): void {
  maplibregl.setWorkerUrl(url);
}

export type MessageLevel = 'info' | 'warning' | 'error';

/** Punto tocado por el usuario (`pickPoint`): posición (ajustada si tocó un vértice o una arista) y a qué se ajustó. */
export interface PickedPoint {
  coord: Position;
  snap: { layerId: string; featureId: string; type: string } | null;
}

export interface SearchOptions {
  /** Servicios que consulta el buscador (por defecto `cartociudad`, `ngbe` y `nominatim`). */
  providers?: SearchProvider[];
  /** Dirección del geocodificador de CartoCiudad (por defecto el del IGN). */
  cartociudadUrl?: string;
  /** Dirección de Nominatim (por defecto la de OpenStreetMap; puede ser un servidor propio). */
  nominatimUrl?: string;
}

/** Resultados de una búsqueda, con los errores de los servicios que han fallado. */
export interface SearchResponse {
  results: SearchResult[];
  errors: Array<{ source: SearchProvider; message: string }>;
}

/** Qué se valida: la capa activa, las capas visibles, todas o las entidades seleccionadas. */
export type ValidationScope = 'active' | 'visible' | 'all' | 'selection';

export interface EditorEvents extends Record<string, unknown> {
  ready: { editor: MapEditor };
  'layers-changed': { layers: LayerInfo[] };
  'layer-groups-changed': { groups: LayerGroup[] };
  'active-layer-changed': { layerId: string | null };
  'features-changed': StoreEvents['features-changed'];
  'selection-changed': { selection: FeatureRef[] };
  'tool-changed': { tool: ToolId };
  'history-changed': StoreEvents['history-changed'];
  'basemap-changed': { id: string };
  'snap-config-changed': { config: SnapConfig };
  'selection-mode-changed': { additive: boolean };
  /** Se espera (o ya no) a que el usuario toque un punto del mapa (`pickPoint`). */
  'pick-point-changed': { active: boolean; prompt: string | null };
  /** Cambian las configuraciones de terreno guardadas («Subir a cota»). */
  'terrain-configs-changed': { configs: TerrainConfig[] };
  'pointer-move': { lngLat: Position | null; snap: SnapResult | null };
  message: { level: MessageLevel; text: string };
  'session-recoverable': SessionSummary;
  autosaved: { savedAt: number };
  'files-loaded': { layers: LayerInfo[]; errors: Array<{ file: string; message: string }> };
  'edit-state-changed': EditState;
  /** Operación larga en curso (leer ficheros, recuperar sesión, generar ficheros). */
  'busy-changed': { busy: boolean; label: string | null };
  /** Han cambiado las capas WMS (añadir, quitar, visibilidad, opacidad, orden). */
  'raster-layers-changed': { layers: RasterLayerInfo[] };
  /** Ha cambiado lo copiado (número de entidades). */
  'clipboard-changed': { count: number };
  /**
   * Se ha pedido pegar (Ctrl+V o `requestPaste`) y los campos no coinciden: la interfaz debería
   * preguntar cómo pasar los atributos y llamar a `paste({ mapping, addFields })`.
   */
  'paste-mapping-needed': PastePlan;
  /** Han cambiado las acciones sobre la selección que se pueden ejecutar (o sus motivos). */
  'commands-changed': { commands: CommandState[] };
  /** Herramientas utilizables con la capa activa (las de dibujo dependen de su tipo de geometría). */
  'available-tools-changed': { tools: ToolId[] };
  /** Han cambiado las incidencias de calidad (al validar, al editar, al ignorar o al corregir). */
  'validation-changed': ValidationSummary;
  'validation-config-changed': { config: ValidationConfig };
  /** Incidencia marcada en el mapa (`null` si ninguna). */
  'issue-focused': { id: string | null };
  /**
   * Consulta de información (GetFeatureInfo) en un punto: primero con `loading` y sin resultados,
   * luego con los resultados de cada capa. `lngLat` es `null` cuando se cierra la consulta.
   */
  'feature-info': { lngLat: Position | null; loading: boolean; results: FeatureInfoResult[]; catastro?: CatastroInfo | null };
  /** Lugar mostrado en el mapa con el buscador (`null` al quitarlo). */
  'search-result-changed': { result: SearchResult | null };
  /** Vista 3D activada o desactivada, o cambiado su ajuste. */
  'view3d-changed': { enabled: boolean; settings: View3DSettings };
  /** Cambió la lista de MDT cargados o alguno de ellos (visibilidad, opacidad, nombre). */
  'dems-changed': { dems: DemInfo[] };
  /** Ha cambiado la posición, el estado o los ajustes del GPS. */
  'gps-changed': GpsState;
  /** Se ha dibujado una entidad (`gps`: tomada con el GPS, para pedir sus atributos). */
  'feature-drawn': FeatureRef & { gps: boolean };
  /** Han cambiado la resolución o el formato de las fotos nuevas. */
  'photo-settings-changed': PhotoSettings;
  /** Ha cambiado la escala del mapa (al terminar de moverlo; denominador, sin redondear) o su bloqueo (`locked`: escala bloqueada o `null`). */
  'scale-changed': { scale: number; locked: number | null };
}

/** Reglas cuya posición es un punto concreto (vértice o cruce): al ir a ellas se acerca a ese punto. */
const POINT_RULES = new Set(['missing-node', 'dangle', 'z-mismatch', 'point-off-line', 'duplicate-vertex', 'stacked-vertex', 'spike', 'z-jump', 'ring-self-intersection', 'rings-cross', 'line-self-intersection']);

const DRAW_KIND: Partial<Record<ToolId, Exclude<GeometryKind, 'Mixed'>>> = {
  'draw-point': 'Point',
  'draw-line': 'LineString',
  'draw-polygon': 'Polygon',
};

/** Tipos de CartoCiudad que son un punto: no hace falta pedir su geometría. */
const POINT_PLACES = new Set(['portal', 'toponimo', 'topónimo', 'ngbe', 'expendeduria', 'expendeduría', 'punto_recarga_electrica']);

/** JSON de una respuesta de texto (con un mensaje claro si no lo es). */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(tr('core.service.notJson'));
  }
}

/** Extensión que abarca varias. */
function unionBbox(boxes: Array<[number, number, number, number]>): [number, number, number, number] {
  return boxes.reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]);
}

/** Tamaño de celda para los mensajes: «2 m», «0,5 m». */
const formatCell = (m: number) => `${m >= 10 ? Math.round(m) : Math.round(m * 10) / 10} m`;

const toolName = (id: ToolId) => tr(`core.tool.${id}` as CoreKey);
const kindName = (k: Exclude<GeometryKind, 'Mixed'>) => tr(`core.kind.${k}` as CoreKey);

/** Cede el control hasta que el navegador haya pintado (con límite, por si la pestaña está oculta). */
function nextPaint(): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (!done) {
        done = true;
        resolve();
      }
    };
    setTimeout(finish, 80);
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(finish));
  });
}

/**
 * Editor vectorial headless sobre MapLibre. No incluye interfaz: la interfaz (Web Component,
 * Angular o propia) usa esta API y sus eventos.
 */
/** Herramientas que crean nodos en los cruces al editar (con la casilla «Nodos en cruces»). */
const NODING_TOOLS = new Set<ToolId>(['draw-point', 'draw-line', 'draw-polygon', 'select', 'vertices', 'move', 'rotate', 'scale', 'continue-line', 'extend-line', 'trim-line', 'fillet', 'mirror', 'draw-rectangle', 'draw-circle', 'segment']);

export class MapEditor {
  readonly events = new Emitter<EditorEvents>();
  readonly store = new FeatureStore();
  readonly map: MlMap;
  readonly ready: Promise<void>;
  readonly basemaps: BasemapDef[];

  private readonly options: MapEditorOptions;
  private readonly snapper: Snapper;
  private readonly renderer: Renderer;
  private readonly tools: Record<ToolId, Tool>;
  private tool: Tool;
  private selection: FeatureRef[] = [];
  private activeLayer: string | null = null;
  private basemapId: string;
  private hover: FeatureRef | null = null;
  private lastSnap: SnapResult | null = null;
  /** Punto que se espera que toque el usuario (`pickPoint`). */
  private picking: { prompt: string; resolve: (p: PickedPoint | null) => void } | null = null;
  private pointerDown = false;
  private autosaver: Autosaver | null = null;
  private recoverable: SavedSession | null = null;
  private disposers: Array<() => void> = [];
  private destroyed = false;
  private previewed = new Set<string>();
  private readonly validator: Validator;
  private focusedIssue: string | null = null;
  /** Parte resaltada (tabla de vértices): entidad y prefijo de ruta. */
  private highlightedPart: { layerId: string; featureId: string; prefix: number[] } | null = null;

  constructor(options: MapEditorOptions) {
    this.options = options;
    this.basemaps = options.basemaps ?? defaultBasemaps({ ...(options.osmTileUrl ? { osmTileUrl: options.osmTileUrl } : {}) });
    this.basemapId = this.basemaps.some((b) => b.id === options.basemap) ? options.basemap! : (this.basemaps[0]?.id ?? 'osm');
    this.snapper = new Snapper(normalizeSnapConfig(options.snapping));
    this.wmsProxy = options.wmsProxy?.trim() || null;
    this.wmsProxyMode = options.wmsProxyMode ?? 'auto';
    if (options.layerOrder) this.setLayerOrderMode(options.layerOrder);
    this.setSearchOptions(options.search ?? {});
    this.validator = new Validator(normalizeValidationConfig(options.validation));
    // Reglas de topología de la validación: todas las capas que forman nodo (visibles o no), con el índice del snapping
    this.validator.topology = {
      connectedLayers: (layerId) => {
        const cfg = this.snapper.config.topology;
        return this.store.getLayers().filter((l) => layersConnect(cfg, layerId, l.id)).map((l) => l.id);
      },
      segmentsIn: (layerIds, box) => this.snapper.segmentsIn(layerIds, box),
      verticesIn: (layerIds, box) => this.snapper.verticesIn(layerIds, box).map((v) => ({ ...v, point: this.isPointFeature(v.layerId, v.featureId) })),
      pointsIn: (layerIds, box) => this.snapper.verticesIn(layerIds, box).filter((v) => this.isPointFeature(v.layerId, v.featureId)),
      nodeTolerance: () => this.snapper.config.topology.tolerance,
      geometryOf: (layerId, featureId) => {
        const f = this.store.getFeature(layerId, featureId);
        return f && f.status !== 'deleted' ? f.geometry : null;
      },
    };

    if (options.workerUrl) setMapLibreWorkerUrl(options.workerUrl);
    const container = typeof options.container === 'string' ? document.querySelector<HTMLElement>(options.container) : options.container;
    if (!container) throw new Error(tr('core.map.noContainer'));

    this.map = new maplibregl.Map({
      container,
      style: this.styleFor(this.basemapId),
      center: options.center ?? [-3.7, 40.2],
      zoom: options.zoom ?? 5.3,
      boxZoom: false,
      attributionControl: { compact: true },
      ...options.mapOptions,
    });
    this.map.addControl(new maplibregl.NavigationControl({ visualizePitch: false }), 'top-right');
    this.map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-right');

    this.coarse = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;
    this.renderer = new Renderer(this.map, this.store, this.coarse, this.labelFonts);
    // Un estilo que MapLibre no admite (la capa se dibuja con uno básico): avisar con el motivo
    this.renderer.onStyleError = (layerId, error) => {
      this.message('warning', tr('core.style.invalid', { layer: this.store.getLayer(layerId)?.name ?? layerId, error }));
    };
    this.tools = {
      select: new SelectTool('select'),
      'select-network': new SelectNetworkTool(),
      'draw-point': new DrawTool('draw-point'),
      'draw-line': new DrawTool('draw-line'),
      'draw-polygon': new DrawTool('draw-polygon'),
      move: new MoveTool(),
      vertices: new SelectTool('vertices'),
      'continue-line': new ContinueLineTool(),
      'split-line': new SplitLineTool(),
      rotate: new TransformTool('rotate'),
      scale: new TransformTool('scale'),
      'cut-polygon': new CutPolygonTool(),
      measure: new MeasureTool(),
      info: new InfoTool(),
      'extend-line': new ExtendLineTool(),
      'trim-line': new TrimLineTool(),
      fillet: new FilletTool(),
      mirror: new MirrorTool(),
      'draw-rectangle': new RectangleTool(),
      'draw-circle': new CircleTool(),
      segment: new SegmentTool(),
    };
    this.tool = this.tools.select;

    this.bindStore();
    this.view3d = new View3D(this.map, normalizeView3DSettings(options.view3d));
    this.demManager = new DemManager(this.map, {
      base: () => {
        const s3 = this.view3d.getSettings();
        return { url: s3.terrainUrl, encoding: s3.terrainEncoding, maxzoom: s3.terrainMaxZoom };
      },
      fetchBlob: (url, signal) => this.fetchBlob(url, signal),
      storage: this.demStorageFor(options),
    });
    this.disposers.push(() => this.demManager.dispose());
    this.gpsSettings = normalizeGpsSettings(options.gps ?? {});
    // Vista 3D: se redibuja con los cambios de entidades, capas y selección
    // (cada capa se rehace solo cuando cambian sus entidades: contador de cambios por capa)
    this.disposers.push(
      this.events.on('features-changed', (e) => {
        this.rev3D.set(e.layerId, (this.rev3D.get(e.layerId) ?? 0) + 1);
        this.schedule3D();
      }),
    );
    for (const ev of ['layers-changed', 'selection-changed'] as const) this.disposers.push(this.events.on(ev, () => this.schedule3D()));
    // Las líneas verticales necesitan el terreno cargado bajo cada punto
    // y, con relieve, su altura cambia al llegar teselas más detalladas: al terminar de cargar se
    // comprueba el suelo bajo unos cuantos puntos y, si ha cambiado, se redibuja
    let groundTimer: ReturnType<typeof setTimeout> | null = null;
    const checkGround = () => {
      groundTimer = null;
      if (this.view3d.isActive() && this.groundSignature() !== this.groundSig) {
        this.groundDirty = true;
        this.schedule3D();
      }
    };
    const onTerrainData = (e: { sourceId?: string; tile?: unknown }) => {
      if (e.sourceId === TERRAIN_SOURCE && e.tile && !groundTimer) groundTimer = setTimeout(checkGround, 250);
    };
    this.map.on('sourcedata', onTerrainData);
    this.map.on('idle', checkGround);
    // Si el dispositivo se queda sin memoria gráfica, el navegador pierde el contexto WebGL: se vuelve
    // al mapa plano (MapLibre lo recupera solo; deck.gl y el relieve, no) y se avisa
    const onContextLost = () => {
      if (!this.view3d.isActive()) return;
      void this.set3DView(false);
      this.message('error', tr('core.view3d.contextLost'));
    };
    this.map.on('webglcontextlost', onContextLost);
    this.disposers.push(() => {
      this.map.off('sourcedata', onTerrainData);
      this.map.off('idle', checkGround);
      this.map.off('webglcontextlost', onContextLost);
      if (groundTimer) clearTimeout(groundTimer);
    });
    // Al cambiar de idioma: incidencias, herramientas y acciones con los textos nuevos
    this.disposers.push(
      i18nEvents.on('locale-changed', () => {
        for (const id of this.validator.validatedLayerIds()) this.validator.refreshLayer(this.store, id);
        if (this.validator.ran) this.emitValidation();
        this.refreshCommands();
        this.events.emit('edit-state-changed', this.getEditState());
      }),
    );
    this.ready = new Promise<void>((resolve) => {
      this.map.once('load', async () => {
        this.styleReady = true;
        this.ensureGlyphs();
        this.renderer.ensureAll();
        this.syncRasters();
        this.demManager.sync();
        this.renderIssues();
        this.bindMap();
        this.bindScale();
        this.tool.activate(this.context);
        await this.initAutosave();
        resolve();
        this.events.emit('ready', { editor: this });
      });
    });
    this.map.on('error', (e) => {
      const err = (e as unknown as { error?: { message?: string } }).error;
      const msg = err?.message ?? '';
      // Imágenes de un servicio WMS: avisar una vez por capa
      const src = (e as unknown as { sourceId?: string }).sourceId;
      if (src?.startsWith('wms-src-')) {
        const r = this.rasters.find((x) => `wms-src-${x.id}` === src);
        if (r && !this.rasterErrors.has(r.id)) {
          this.rasterErrors.add(r.id);
          this.message('warning', tr(r.useProxy || !this.wmsProxy ? (this.wmsProxy ? 'core.raster.imagesFailedProxy' : 'core.raster.imagesFailedCors') : 'core.raster.imagesFailed', { title: r.title }));
        }
        return;
      }
      // Errores de teselas del fondo: avisar una sola vez por sesión
      if (/tile|fetch|load|Failed/i.test(msg) && !this.tileErrorShown) {
        this.tileErrorShown = true;
        this.message('warning', tr('core.basemap.tilesFailed'));
      }
    });
  }

  private tileErrorShown = false;
  private rasterErrors = new Set<string>();
  /** Dispositivo táctil principal (asas y tolerancias más grandes). */
  private readonly coarse: boolean;
  private lastTouchAt = 0;
  /** El estilo está cargado y se pueden añadir fuentes/capas (no confundir con map.loaded(), que espera a las teselas). */
  private styleReady = false;

  // =========================================================================================
  // Capas
  // =========================================================================================

  getLayers(): LayerInfo[] {
    return this.store.getLayers();
  }

  getLayer(id: string): LayerInfo | null {
    return this.store.getLayer(id);
  }

  /** Crea una capa vacía en memoria. */
  createLayer(name: string, geometryKind: GeometryKind, opts: { hasZ?: boolean; fields?: FieldDef[]; style?: Partial<LayerStyle> } = {}): LayerInfo {
    const layer = this.store.addLayer({
      name,
      source: memorySource(opts.hasZ ?? false),
      geometryKind,
      fields: opts.fields ?? [],
      ...(opts.style ? { style: opts.style } : {}),
    });
    this.setActiveLayer(layer.id);
    return layer;
  }

  removeLayer(id: string): void {
    this.setSelection(this.selection.filter((r) => r.layerId !== id));
    this.store.removeLayer(id);
    if (this.activeLayer === id) this.setActiveLayer(this.store.getLayers().at(-1)?.id ?? null);
    else this.refreshAvailableTools();
  }

  updateLayer(id: string, patch: Parameters<FeatureStore['updateLayer']>[1]): LayerInfo {
    return this.store.updateLayer(id, patch);
  }

  /**
   * Colorea la capa según un campo: por categorías (valores más frecuentes) o por rangos de un campo
   * numérico, con las clases calculadas a partir de sus entidades. `null` vuelve al color único.
   */
  setLayerThematic(
    id: string,
    spec: { kind: 'categories'; field: string } | { kind: 'ranges'; field: string; classes?: number; method?: RangeMethod; ramp?: RampName } | null,
  ): LayerInfo {
    if (!spec) return this.store.updateLayer(id, { style: { thematic: undefined } });
    const rows = this.store
      .getFeatures(id)
      .filter((f) => f.status !== 'deleted')
      .map((f) => f.properties);
    const thematic =
      spec.kind === 'categories' ? categoriesStyle(spec.field, distinctValues(rows, spec.field)) : rangesStyle(spec.field, numericValues(rows, spec.field), spec.classes ?? 5, spec.method ?? 'equal', spec.ramp ?? 'green-red');
    return this.store.updateLayer(id, { style: { thematic } });
  }

  /**
   * Etiqueta las entidades de la capa (`null` las quita). `text` es una plantilla: `{campo}`, texto fijo
   * y funciones (`{MAYUS(nombre)} ({codigo})`); lo que no se indica conserva el valor anterior o el
   * de `DEFAULT_LABEL`.
   */
  setLayerLabel(id: string, label: Partial<LabelStyle> | null): LayerInfo {
    if (!label) return this.store.updateLayer(id, { style: { label: undefined } });
    const prev = this.store.getLayer(id)?.style.label;
    return this.store.updateLayer(id, { style: { label: normalizeLabel({ ...prev, ...label }) } });
  }

  /** Tipografías que se pueden elegir para las etiquetas. */
  get labelFonts(): LabelFont[] {
    return this.options.labelFonts?.length ? this.options.labelFonts : LABEL_FONTS;
  }

  // --- Visibilidad por escala -------------------------------------------------------------------

  /** Escala actual del mapa (denominador: 5000 = 1:5 000), a 96 píxeles por pulgada y en el centro. */
  getScale(): number {
    return scaleForZoom(this.map.getZoom(), this.map.getCenter().lat);
  }

  /** Lleva el mapa a esa escala (sin mover el centro). Con la escala bloqueada, la bloquea en la nueva. */
  zoomToScale(scale: number): void {
    if (!(scale > 0)) return;
    if (this.scaleLock !== null) return this.setScaleLock(scale);
    this.map.easeTo({ zoom: zoomForScale(scale, this.map.getCenter().lat), duration: 400 });
  }

  /** Escala bloqueada (denominador) o `null`. */
  private scaleLock: number | null = null;
  /** Límites de zoom del mapa antes de bloquear la escala. */
  private zoomLimits: [number, number] | null = null;

  /** Escala bloqueada (denominador) o `null` si se puede acercar y alejar libremente. */
  getScaleLock(): number | null {
    return this.scaleLock;
  }

  /**
   * Bloquea la escala del mapa (`null` la desbloquea): no se puede acercar ni alejar (rueda, pellizco,
   * botones, teclado ni «ir a la capa»), solo desplazarse. Sirve para trabajar a una escala concreta
   * sin tomar más detalle del necesario. `true` bloquea la escala actual (redondeada).
   */
  setScaleLock(scale: number | true | null): void {
    const value = scale === true ? roundScale(this.getScale()) : scale !== null && scale > 0 ? Math.round(scale) : null;
    if (value === this.scaleLock) return;
    if (value !== null && !this.zoomLimits) this.zoomLimits = [this.map.getMinZoom(), this.map.getMaxZoom()];
    this.scaleLock = value;
    if (value === null) {
      const [min, max] = this.zoomLimits ?? [0, 22];
      this.zoomLimits = null;
      this.map.setMinZoom(min);
      this.map.setMaxZoom(max);
      this.refreshZoomButtons();
    } else this.applyScaleLock();
    this.emitScale();
  }

  /**
   * Los botones de zoom de MapLibre solo se actualizan con un evento `move`: si al cambiar los límites
   * el zoom no se mueve (ya era el del bloqueo), se quedarían como estaban. Un `jumpTo` vacío emite
   * `move` sin cambiar la vista (si el mapa se está moviendo, ya lo hará él al terminar).
   */
  private refreshZoomButtons(): void {
    if (!this.map.isMoving()) this.map.jumpTo({});
  }

  /** Fija el zoom a la escala bloqueada en la latitud actual (al desplazarse hacia el norte o el sur cambia). */
  private applyScaleLock(): void {
    if (this.scaleLock === null) return;
    const z = Math.max(0, Math.min(24, zoomForScale(this.scaleLock, this.map.getCenter().lat)));
    if (Math.abs(this.map.getMinZoom() - z) < 1e-6 && Math.abs(this.map.getMaxZoom() - z) < 1e-6) return;
    this.map.setMinZoom(0);
    this.map.setMaxZoom(z);
    this.map.setMinZoom(z);
    this.refreshZoomButtons();
  }

  private emitScale(): void {
    this.lastScale = this.getScale();
    this.events.emit('scale-changed', { scale: this.lastScale, locked: this.scaleLock });
  }

  /**
   * Límites de escala de la capa o de sus etiquetas (`labels`): `minScale` es la escala más alejada
   * a la que se ven (denominador) y `maxScale`, la más cercana; sin definir, sin límite.
   */
  setLayerScaleRange(id: string, range: ScaleRange, target: 'layer' | 'labels' = 'layer'): LayerInfo {
    const r = normalizeScaleRange(range);
    const patch = { minScale: r.minScale, maxScale: r.maxScale };
    if (target === 'labels') {
      const layer = this.store.getLayer(id);
      if (!layer?.style.label) throw new Error(tr('core.scale.noLabels'));
      return this.setLayerLabel(id, patch);
    }
    return this.store.updateLayer(id, { style: patch });
  }

  /** Si la capa (o sus etiquetas, con `labels`) se ve a la escala actual por sus límites de escala. */
  isLayerInScale(id: string, target: 'layer' | 'labels' = 'layer'): boolean {
    const style = this.store.getLayer(id)?.style;
    if (!style) return false;
    const scale = this.getScale();
    if (!inScaleRange(style, scale)) return false;
    return target === 'layer' || inScaleRange(style.label, scale);
  }

  private lastScale = 0;

  /** Al terminar de mover el mapa: rango de zoom de cada escala (depende de la latitud) y aviso del cambio. */
  private bindScale(): void {
    this.lastScale = this.getScale();
    const onMoveEnd = () => {
      this.applyScaleLock();
      this.renderer.applyScaleRanges();
      const scale = this.getScale();
      if (Math.abs(scale - this.lastScale) / this.lastScale < 1e-4) return;
      this.emitScale();
    };
    this.map.on('moveend', onMoveEnd);
    this.disposers.push(() => this.map.off('moveend', onMoveEnd));
  }

  setLayerVisible(id: string, visible: boolean): void {
    this.store.updateLayer(id, { visible });
    if (!visible) this.setSelection(this.selection.filter((r) => r.layerId !== id));
  }

  /** Orden de dibujo (la primera, abajo). */
  reorderLayers(order: string[]): void {
    this.store.reorderLayers(order);
  }

  private layerOrder: LayerOrderMode = 'geometry';

  /** Dónde se colocan las capas que se carguen a partir de ahora (ver `MapEditorOptions.layerOrder`). */
  setLayerOrderMode(mode: LayerOrderMode): void {
    this.layerOrder = mode === 'load' ? 'load' : 'geometry';
  }

  getLayerOrderMode(): LayerOrderMode {
    return this.layerOrder;
  }

  /** Agrupa las capas cargadas que vienen del mismo fichero (al menos dos) con el nombre del fichero. */
  private groupLoaded(pairs: ReadonlyArray<readonly [string | undefined, string]>): void {
    const byOrigin = new Map<string, string[]>();
    for (const [origin, id] of pairs) if (origin) byOrigin.set(origin, [...(byOrigin.get(origin) ?? []), id]);
    for (const [origin, ids] of byOrigin) {
      if (ids.length < 2) continue;
      const base = origin.split(/[\\/]/).pop()!;
      this.store.addGroup(base.replace(/\.[^.]+$/, '') || base, ids);
    }
  }

  // --- Grupos de capas y visibilidad ---------------------------------------------------------

  /** Grupos de capas en el orden del panel (de arriba abajo). */
  getLayerGroups(): LayerGroup[] {
    return this.store.getGroups();
  }

  /** Capas de un grupo en orden de dibujo (la primera, abajo). */
  getLayerGroupLayers(groupId: string): string[] {
    return this.store.groupLayers(groupId);
  }

  /** Crea un grupo con esas capas; queda donde estaba la más baja de ellas. */
  createLayerGroup(name: string, layerIds: string[]): LayerGroup | null {
    return this.store.addGroup(name.trim() || tr('core.group.default'), layerIds);
  }

  renameLayerGroup(groupId: string, name: string): void {
    if (name.trim()) this.store.updateGroup(groupId, { name: name.trim() });
  }

  setLayerGroupCollapsed(groupId: string, collapsed: boolean): void {
    this.store.updateGroup(groupId, { collapsed });
  }

  /** Deshace el grupo: sus capas quedan sueltas en el mismo sitio. */
  ungroupLayers(groupId: string): void {
    this.store.ungroup(groupId);
  }

  /** Quita el grupo y todas sus capas. */
  removeLayerGroup(groupId: string): void {
    for (const id of this.store.groupLayers(groupId)) this.removeLayer(id);
  }

  /** Mete una capa en un grupo (`null`: la saca). */
  setLayerGroup(layerId: string, groupId: string | null): void {
    this.store.setLayerGroup(layerId, groupId);
  }

  /** Sube (`1`) o baja (`-1`) una capa un puesto; dentro de su grupo si lo tiene. */
  moveLayer(layerId: string, dir: 1 | -1): boolean {
    return this.store.moveLayer(layerId, dir);
  }

  /** Sube o baja un grupo entero un puesto. */
  moveLayerGroup(groupId: string, dir: 1 | -1): boolean {
    return this.store.moveGroup(groupId, dir);
  }

  /** Encuadra todas las capas del grupo. */
  zoomToLayerGroup(groupId: string): void {
    this.fitLayers(this.store.groupLayers(groupId));
  }

  /** Visibilidad del grupo: todas visibles, ninguna o algunas. */
  getLayerGroupVisibility(groupId: string): 'all' | 'none' | 'some' {
    const ids = this.store.groupLayers(groupId);
    const n = ids.filter((id) => this.store.getLayer(id)?.visible).length;
    return n === 0 ? 'none' : n === ids.length ? 'all' : 'some';
  }

  /** Muestra u oculta todas las capas del grupo. */
  setLayerGroupVisible(groupId: string, visible: boolean): void {
    for (const id of this.store.groupLayers(groupId)) if (this.store.getLayer(id)?.visible !== visible) this.setLayerVisible(id, visible);
  }

  /** Muestra u oculta todas las capas, vectoriales y de imagen (WMS/WMTS). */
  setAllLayersVisible(visible: boolean): void {
    for (const l of this.store.getLayers()) if (l.visible !== visible) this.setLayerVisible(l.id, visible);
    if (this.rasters.some((r) => r.visible !== visible)) {
      this.rasters = this.rasters.map((r) => ({ ...r, visible }));
      this.rastersChanged();
    }
    for (const d of this.getDems()) if (d.visible !== visible) this.updateDem(d.id, { visible });
  }

  /** Invierte la visibilidad de todas las capas, vectoriales y de imagen. */
  invertLayersVisibility(): void {
    for (const l of this.store.getLayers()) this.setLayerVisible(l.id, !l.visible);
    if (this.rasters.length) {
      this.rasters = this.rasters.map((r) => ({ ...r, visible: !r.visible }));
      this.rastersChanged();
    }
    for (const d of this.getDems()) this.updateDem(d.id, { visible: !d.visible });
  }

  /** Coloca las capas recién cargadas según el modo de orden. */
  private placeLoaded(ids: string[]): void {
    if (this.layerOrder !== 'geometry' || !ids.length) return;
    const layers = this.store.getLayers();
    const order = orderByGeometry(layers, ids);
    if (order.some((id, i) => id !== layers[i]?.id)) this.store.reorderLayers(order);
  }

  getActiveLayerId(): string | null {
    return this.activeLayer;
  }

  setActiveLayer(id: string | null): void {
    if (id && !this.store.hasLayer(id)) return;
    if (this.activeLayer === id) return;
    this.activeLayer = id;
    this.events.emit('active-layer-changed', { layerId: id });
    this.refreshAvailableTools();
  }

  zoomToLayer(id: string): void {
    const b = this.layerBounds(id);
    if (b) this.fitBounds(b);
  }

  /** Atributos: modifica las propiedades de una entidad (con deshacer). */
  setFeatureProperties(layerId: string, featureId: string, properties: Record<string, unknown>, merge = true): void {
    this.store.transact('Editar atributos', (tx) => tx.setProperties(layerId, featureId, properties, merge));
  }

  /**
   * Calcula un campo en varias entidades a la vez (un solo paso de deshacer): un valor fijo, otro
   * campo o una medida de la geometría (longitud, área, cotas, vértices). Devuelve cuántas cambian.
   */
  calculateField(layerId: string, featureIds: readonly string[], field: string, source: FieldCalcSource, opts: { decimals?: number } = {}): number {
    const layer = this.store.getLayer(layerId);
    const target = layer?.fields.find((f) => f.name === field);
    if (!layer || !target || !layer.editable) return 0;
    const changes: Array<[string, unknown]> = [];
    for (const id of featureIds) {
      const f = this.store.getFeature(layerId, id);
      if (!f || f.status === 'deleted') continue;
      const v = computeFieldValue(f, target, source, opts.decimals);
      if ((f.properties[field] ?? null) !== v) changes.push([id, v]);
    }
    if (changes.length) this.store.transact('Calcular campo', (tx) => changes.forEach(([id, v]) => tx.setProperties(layerId, id, { [field]: v }, true)));
    return changes.length;
  }

  /** Esquema de atributos de la capa (con deshacer). Al renombrar se mueven los valores. */
  setLayerFields(layerId: string, fields: FieldDef[], renames: Record<string, string> = {}): void {
    const layer = this.store.getLayer(layerId);
    if (!layer) return;
    const removed = layer.fields.filter((f) => !fields.some((n) => n.name === f.name) && !renames[f.name]).map((f) => f.name);
    this.store.transact('Editar campos', (tx) => {
      tx.setFields(layerId, fields);
      if (!Object.keys(renames).length && !removed.length) return;
      for (const f of this.store.getFeatures(layerId)) {
        const props = { ...f.properties };
        for (const [from, to] of Object.entries(renames)) {
          if (from in props) {
            props[to] = props[from];
            delete props[from];
          }
        }
        for (const r of removed) delete props[r];
        tx.setProperties(layerId, f.id, props, false);
      }
    });
  }

  // =========================================================================================
  // Ficheros
  // =========================================================================================

  /** Carga ficheros (File del navegador o {name, data}). Devuelve las capas añadidas. */
  loadFiles(files: Array<File | InputFile>, opts: { zoom?: boolean } = {}): Promise<LayerInfo[]> {
    return this.withBusy(tr('core.busy.reading'), () => this.loadFilesNow(files, opts));
  }

  private async loadFilesNow(files: Array<File | InputFile>, opts: { zoom?: boolean }): Promise<LayerInfo[]> {
    // Los MDT sueltos (GeoTIFF/COG, ASC) se leen del propio File: un COG grande no se copia entero en memoria
    const fileName = (f: File | InputFile) => ('data' in f ? f.name : (f as File).webkitRelativePath || f.name);
    const demFiles = files.filter((f) => !('data' in f) && isDemFile(f.name)) as File[];
    const inputs: InputFile[] = await Promise.all(
      files.filter((f) => !demFiles.includes(f as File)).map(async (f) => ('data' in f ? f : { name: fileName(f), data: await (f as File).arrayBuffer() })),
    );
    const { layers, errors, images, dems } = await readFiles(inputs, this.options.io);
    const demInputs: Array<DemFile & { prj?: string }> = [...demFiles.map((f) => ({ name: fileName(f), data: f as Blob, ...prjFor(f.name, inputs) })), ...dems];
    if (demInputs.length) {
      const loaded = await this.loadDemsNow(demInputs, errors);
      if (loaded.length && opts.zoom !== false && !layers.length) this.fitBounds(unionBbox(loaded.map((d) => d.bbox)));
    }
    if (images.length) {
      const n = await this.storeLoadedImages(images);
      if (n) this.message('info', tr('core.photo.loaded', { count: n }));
    }
    const added: LayerInfo[] = [];
    for (const l of layers) {
      const info = this.store.addLayer({ name: l.name, source: l.source, features: l.features, ...(l.fields ? { fields: l.fields } : {}) });
      added.push(info);
      for (const w of l.warnings) this.message('warning', `${l.name}: ${w}`);
    }
    this.placeLoaded(added.map((l) => l.id));
    this.groupLoaded(layers.map((l, i) => [l.origin, added[i]!.id] as const));
    for (const e of errors) this.message('error', `${e.file}: ${e.message}`);
    if (added.length) {
      this.setActiveLayer(added.at(-1)!.id);
      this.message('info', added.length === 1 ? tr('core.files.loadedOne', { name: added[0]!.name, count: this.store.featureCount(added[0]!.id) }) : tr('core.files.loaded', { count: added.length }));
      if (opts.zoom !== false) this.fitLayers(added.map((l) => l.id));
    }
    this.events.emit('files-loaded', { layers: added, errors });
    return added;
  }

  /** Genera el fichero de una capa (por defecto en su formato y CRS de origen). */
  exportLayer(layerId: string, options: ExportOptions = {}): Promise<ExportResult> {
    return this.withBusy(tr('core.busy.exporting'), async () => {
      const layer = this.store.getLayer(layerId);
      if (!layer) throw new Error(tr('core.layer.notFound', { id: layerId }));
      let res = await writeLayer(layer, this.store.getFeatures(layerId, { includeDeleted: true }), options, this.options.io);
      const photos = options.photos ? this.getLayerPhotos(layerId, options.scope ?? 'all') : [];
      if (photos.length) res = await this.zipWithPhotos(res, photos);
      for (const w of res.warnings) this.message('warning', `${layer.name}: ${w}`);
      return res;
    });
  }

  /** `true` mientras hay una operación larga en curso. */
  isBusy(): boolean {
    return this.busyDepth > 0;
  }

  private busyDepth = 0;

  /** Marca el editor como ocupado (evento `busy-changed`) y deja que el navegador pinte el aviso antes de empezar. */
  private async withBusy<T>(label: string, fn: () => Promise<T>): Promise<T> {
    if (this.busyDepth++ === 0) this.events.emit('busy-changed', { busy: true, label });
    try {
      await nextPaint();
      return await fn();
    } finally {
      if (--this.busyDepth === 0) this.events.emit('busy-changed', { busy: false, label: null });
    }
  }

  /** Como `withBusy`, pero solo avisa de que está ocupado si tarda más de `delay` ms (operaciones normalmente instantáneas). */
  private async withBusyIfSlow<T>(label: string, fn: () => Promise<T>, delay = 250): Promise<T> {
    let shown = false;
    const timer = setTimeout(() => {
      shown = true;
      if (this.busyDepth++ === 0) this.events.emit('busy-changed', { busy: true, label });
    }, delay);
    try {
      return await fn();
    } finally {
      clearTimeout(timer);
      if (shown && --this.busyDepth === 0) this.events.emit('busy-changed', { busy: false, label: null });
    }
  }

  /** Exporta y descarga en el navegador. */
  /**
   * ZIP con todas las capas del grupo: cada una en el formato y CRS pedidos o, sin ellos, en los
   * suyos (como `exportLayer`). Los Shapefile y las fotos van sueltos dentro del ZIP, no en otro ZIP.
   * Con `scope: 'changes'` se saltan las capas sin cambios. `fileName`: el del ZIP (por defecto, el grupo).
   */
  exportLayerGroup(groupId: string, options: ExportOptions = {}): Promise<ExportResult> {
    return this.withBusy(tr('core.busy.exporting'), async () => {
      const group = this.store.getGroup(groupId);
      if (!group) throw new Error(tr('core.group.notFound', { id: groupId }));
      const { fileName, ...layerOptions } = options;
      const zip = new JSZip();
      let written = 0;
      for (const id of [...this.store.groupLayers(groupId)].reverse()) {
        const ch = this.store.changeSummary(id);
        if (options.scope === 'changes' && !(ch.new + ch.modified + ch.deleted)) continue;
        const res = await this.exportLayer(id, layerOptions);
        const files: Array<[string, Uint8Array]> = [];
        if (res.mimeType === 'application/zip') {
          const inner = await JSZip.loadAsync(res.data);
          for (const f of Object.values(inner.files)) if (!f.dir) files.push([f.name, await f.async('uint8array')]);
        } else files.push([res.fileName, res.data]);
        // Dos capas con el mismo nombre: la segunda va en su propia carpeta (las fotos se comparten)
        const clash = files.some(([n]) => !n.startsWith('fotos/') && zip.file(n));
        const prefix = clash ? `${sanitizeFileName(this.store.getLayer(id)!.name)}_${written + 1}/` : '';
        for (const [n, d] of files) {
          if (n.startsWith('fotos/')) {
            if (!zip.file(n)) zip.file(n, d);
          } else zip.file(prefix + n, d);
        }
        written++;
      }
      if (!written) throw new Error(tr('core.group.exportEmpty', { name: group.name }));
      const data = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
      return { fileName: `${sanitizeFileName(fileName ?? group.name)}.zip`, data, mimeType: 'application/zip', warnings: [] };
    });
  }

  async downloadLayerGroup(groupId: string, options: ExportOptions = {}): Promise<ExportResult> {
    const res = await this.exportLayerGroup(groupId, options);
    downloadBlob(res.data, res.fileName, res.mimeType);
    return res;
  }

  async downloadLayer(layerId: string, options: ExportOptions = {}): Promise<ExportResult> {
    const res = await this.exportLayer(layerId, options);
    downloadBlob(res.data, res.fileName, res.mimeType);
    return res;
  }

  // =========================================================================================
  // Herramientas, selección e historial
  // =========================================================================================

  getTool(): ToolId {
    return this.tool.id;
  }

  /**
   * Herramientas utilizables con la capa activa. Las de dibujo solo lo están si la capa activa es
   * editable, visible y del tipo de geometría correspondiente (o mixta).
   */
  getAvailableTools(): ToolId[] {
    return (Object.keys(this.tools) as ToolId[]).filter((id) => this.isToolAvailable(id));
  }

  isToolAvailable(id: ToolId): boolean {
    const kind = DRAW_KIND[id];
    if (!kind) return this.tools[id]?.availability?.(this.context) == null;
    const layer = this.activeLayer ? this.store.getLayer(this.activeLayer) : null;
    if (!layer || !layer.editable || !layer.visible) return false;
    return layer.geometryKind === 'Mixed' || layer.geometryKind === kind;
  }

  /** Por qué una herramienta no está disponible ahora (`null` si lo está), para mostrarlo al usuario. */
  getToolUnavailableReason(id: ToolId): string | null {
    return this.isToolAvailable(id) ? null : this.toolUnavailableReason(id);
  }

  /** Explica por qué una herramienta no está disponible (para avisos). */
  private toolUnavailableReason(id: ToolId): string {
    const kind = DRAW_KIND[id];
    const layer = this.activeLayer ? this.store.getLayer(this.activeLayer) : null;
    if (!kind) return this.tools[id]?.availability?.(this.context) ?? '';
    if (!layer) return tr('core.tool.needsLayer', { tool: toolName(id) });
    if (!layer.editable) return tr('core.tool.layerLocked', { tool: toolName(id), layer: layer.name });
    if (!layer.visible) return tr('core.tool.layerHidden', { tool: toolName(id), layer: layer.name });
    return tr('core.tool.wrongKind', { tool: toolName(id), kind: kindName(kind), layer: layer.name });
  }

  private availableKey = '';

  /** Avisa si cambian las herramientas disponibles y abandona la actual si deja de serlo. */
  private refreshAvailableTools(): void {
    const tools = this.getAvailableTools();
    const key = tools.join(',');
    if (key !== this.availableKey) {
      this.availableKey = key;
      this.events.emit('available-tools-changed', { tools });
    }
    if (!this.isToolAvailable(this.tool.id)) this.setTool('select');
  }

  setTool(id: ToolId): void {
    const next = this.tools[id];
    if (!next || next === this.tool) return;
    if (!this.isToolAvailable(id)) {
      this.message('warning', this.toolUnavailableReason(id));
      return;
    }
    this.tool.deactivate();
    this.tool = next;
    if (this.gpsRecording && (!(next instanceof DrawTool) || next.kind === 'Point')) this.setGpsRecording(false);
    if (this.gpsAverage) this.cancelGpsAverage();
    this.highlightedPart = null;
    this.tool.activate(this.context);
    this.lastSnap = null;
    this.updateCursor();
    this.redraw();
    this.events.emit('tool-changed', { tool: id });
    this.emitEditState();
  }

  // --- Acciones de edición (para botones en pantallas táctiles) -------------------------------

  getEditState(): EditState {
    const anchored = !!this.tool.numericAnchor?.();
    return {
      tool: this.tool.id,
      sketchVertices: 0,
      canFinish: false,
      activeVertex: false,
      activeVertexPath: null,
      hint: null,
      canApply: false,
      applyLabel: null,
      canCancel: false,
      numericInput: anchored,
      ortho: this.orthoMode,
      constrainable: anchored,
      inputs: this.tool.inputs?.() ?? [],
      sharedVertices: this.selectionHasSharedVertices(),
      linkShared: this.linkShared,
      nodeCrossings: this.nodingApplies() ? this.nodeCrossingsOn : null,
      ...this.tool.editState?.(),
    };
  }

  /** Cambia un dato de la herramienta activa (radio del empalme, ancho del rectángulo, copia…). */
  setToolInput(id: string, value: number | boolean | null): void {
    this.tool.setInput?.(id, value);
    this.events.emit('edit-state-changed', this.getEditState());
  }

  // --- Topología ---------------------------------------------------------------------------------

  /** Mover juntos los vértices compartidos al editar; si no, cada entidad se edita por separado. */
  private linkShared = true;

  /**
   * Edición de vértices compartidos: juntos (`true`, por defecto) o cada entidad por separado. Solo
   * afecta a la edición de vértices; las reglas de topología no cambian.
   */
  setLinkSharedVertices(on: boolean): void {
    if (this.linkShared === on) return;
    this.linkShared = on;
    this.events.emit('edit-state-changed', this.getEditState());
  }

  /** La entidad que se edita con seleccionar/vértices tiene algún vértice que es nodo compartido. */
  private selectionHasSharedVertices(): boolean {
    if (this.tool.id !== 'select' && this.tool.id !== 'vertices') return false;
    if (!this.snapper.config.topology.enabled) return false;
    const sel = this.selection;
    if (sel.length !== 1 || !this.isEditable(sel[0]!.layerId)) return false;
    const g = this.store.getFeature(sel[0]!.layerId, sel[0]!.featureId)?.geometry;
    if (!g) return false;
    const vertices = getVertices(g);
    return vertices.length <= 5000 && vertices.some((v) => this.isSharedVertex(sel[0]!, v.coord));
  }

  /** Crear nodos en los cruces al editar con las herramientas que lo admiten. */
  private nodeCrossingsOn = true;

  /**
   * Nodos en cruces: con `true` (por defecto), al dibujar o editar con las herramientas que lo admiten
   * se inserta un vértice donde la geometría corta o toca a otras de las capas con las que forma nodo.
   */
  setNodeCrossings(on: boolean): void {
    if (this.nodeCrossingsOn === on) return;
    this.nodeCrossingsOn = on;
    this.events.emit('edit-state-changed', this.getEditState());
  }

  /** La herramienta activa crea nodos en los cruces y la capa que se edita tiene topología. */
  private nodingApplies(): boolean {
    if (!NODING_TOOLS.has(this.tool.id) || !this.snapper.config.topology.enabled) return false;
    const layers = new Set(this.selection.map((r) => r.layerId));
    if (this.activeLayer) layers.add(this.activeLayer);
    return [...layers].some((id) => this.isEditable(id) && this.topologyLayers(id).length > 0);
  }

  /** El almacén tal cual, pero sus transacciones crean los nodos en los cruces (si está activado). */
  private nodingStore(layers?: string[]): FeatureStore {
    const store = this.store;
    const applies = () => (layers ? this.snapper.config.topology.enabled && layers.some((id) => this.isEditable(id) && this.topologyLayers(id).length > 0) : this.nodingApplies());
    const transact = <T>(label: string, fn: (tx: Transaction) => T): T => {
      let points: Position[] = [];
      const result = store.transact(label, (tx) => {
        const r = fn(tx);
        if (this.nodeCrossingsOn && applies()) points = this.nodeTransaction(tx);
        return r;
      });
      if (points.length) this.renderer.flashNodes(points);
      return result;
    };
    return new Proxy(store, {
      get(target, prop) {
        if (prop === 'transact') return transact;
        const v = Reflect.get(target, prop, target) as unknown;
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      },
    });
  }

  /**
   * Inserta los vértices de nodo donde las entidades cambiadas en la transacción cortan o tocan a otras
   * de las capas con las que forman nodo (y entre ellas). Devuelve los nodos creados.
   */
  private nodeTransaction(tx: Transaction): Position[] {
    const tol = this.snapper.config.topology.tolerance;
    const key = (layerId: string, featureId: string) => `${layerId}\u0000${featureId}`;
    const changed: Array<{ ref: FeatureRef; key: string; layers: string[]; segments: NodeSegment[] }> = [];
    // Puntos dibujados o movidos: crean el nodo en las líneas sobre las que caen
    const movedPoints: Array<{ key: string; layers: string[]; coords: Position[] }> = [];
    for (const c of tx.featureChanges.values()) {
      const f = this.store.getFeature(c.layerId, c.featureId);
      if (!f?.geometry || f.status === 'deleted') continue;
      const layers = this.topologyLayers(c.layerId);
      if (!layers.length) continue;
      const k = key(c.layerId, c.featureId);
      const g = f.geometry;
      if (g.type === 'Point' || g.type === 'MultiPoint') {
        movedPoints.push({ key: k, layers, coords: g.type === 'Point' ? [g.coordinates] : g.coordinates });
        continue;
      }
      const segments = getSegments(g).map((sg) => ({ key: k, a: sg.a, b: sg.b, insertPath: sg.insertPath }));
      if (segments.length) changed.push({ ref: { layerId: c.layerId, featureId: c.featureId }, key: k, layers, segments });
    }
    if (!changed.length && !movedPoints.length) return [];
    const changedKeys = new Set(changed.map((c) => c.key));
    const refs = new Map<string, FeatureRef>(changed.map((c) => [c.key, c.ref]));
    const inserts: NodeInsert[] = [];
    const cfg = this.snapper.config.topology;
    for (const pt of movedPoints) {
      for (const p of pt.coords) {
        for (const sg of this.snapper.segmentsIn(pt.layers, this.metreBox(p, tol))) {
          const k = key(sg.layerId, sg.featureId);
          if (changedKeys.has(k) || k === pt.key) continue;
          const hit = pointNode(p, { key: k, a: sg.a, b: sg.b, insertPath: [...sg.pathA.slice(0, -1), sg.pathA[sg.pathA.length - 1]! + 1] }, tol);
          if (!hit) continue;
          refs.set(k, { layerId: sg.layerId, featureId: sg.featureId });
          inserts.push(hit);
        }
      }
    }
    changed.forEach((f, i) => {
      for (const s of f.segments) {
        const a = this.metreBox(s.a, tol);
        const b = this.metreBox(s.b, tol);
        const box = { minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY) };
        // Con las demás entidades (el índice no tiene aún los cambios de esta transacción: esas van aparte)
        for (const sg of this.snapper.segmentsIn(f.layers, box)) {
          const k = key(sg.layerId, sg.featureId);
          if (changedKeys.has(k)) continue;
          const hits = segmentNodes(s, { key: k, a: sg.a, b: sg.b, insertPath: [...sg.pathA.slice(0, -1), sg.pathA[sg.pathA.length - 1]! + 1] }, tol);
          if (hits.length) refs.set(k, { layerId: sg.layerId, featureId: sg.featureId });
          inserts.push(...hits);
        }
        // Con las otras entidades cambiadas
        for (const g of changed.slice(i + 1)) {
          if (!layersConnect(cfg, f.ref.layerId, g.ref.layerId)) continue;
          for (const t of g.segments) inserts.push(...segmentNodes(s, t, tol));
        }
      }
    });
    const points: Position[] = [];
    for (const [k, ref] of refs) {
      const mine = inserts.filter((x) => x.key === k);
      if (!mine.length) continue;
      const g = clone(this.store.getFeature(ref.layerId, ref.featureId)?.geometry ?? null);
      if (!g) continue;
      const done = applyNodeInserts(g, mine, tol);
      if (!done.length) continue;
      tx.setGeometry(ref.layerId, ref.featureId, g);
      for (const p of done) if (!points.some((q) => this.metres(p, q) <= tol)) points.push(p);
    }
    return points;
  }

  /** Si un vértice es nodo compartido (caché por posición; se vacía al cambiar entidades o reglas). */
  private topoCache = new Map<string, boolean>();

  /** Capas (editables y visibles) que forman nodo con `layerId`. */
  private topologyLayers(layerId: string): string[] {
    const cfg = this.snapper.config.topology;
    if (!cfg.enabled) return [];
    return this.store
      .getLayers()
      .filter((l) => l.editable && l.visible && layersConnect(cfg, layerId, l.id))
      .map((l) => l.id);
  }

  /** Caja (lon/lat) de `tol` metros alrededor de un punto. */
  private metreBox(c: Position, tol: number) {
    const dLat = tol / 111_320;
    const dLon = dLat / Math.max(0.01, Math.cos((c[1]! * Math.PI) / 180));
    return { minX: c[0]! - dLon, minY: c[1]! - dLat, maxX: c[0]! + dLon, maxY: c[1]! + dLat };
  }

  /** Distancia en planta (metros, aproximada para distancias cortas). */
  private metres(a: Position, b: Position): number {
    const k = Math.cos((((a[1]! + b[1]!) / 2) * Math.PI) / 180);
    return Math.hypot((a[0]! - b[0]!) * k, a[1]! - b[1]!) * 111_320;
  }

  /** Vértices de otras entidades que son el mismo nodo que `coord` (ver `ToolContext.sharedVertices`). */
  sharedVertices(ref: FeatureRef, coord: Position): SharedVertex[] {
    const layers = this.topologyLayers(ref.layerId);
    if (!layers.length) return [];
    const tol = this.snapper.config.topology.tolerance;
    const seen = new Set<string>();
    const out: SharedVertex[] = [];
    for (const v of this.snapper.verticesIn(layers, this.metreBox(coord, tol))) {
      if (v.layerId === ref.layerId && v.featureId === ref.featureId) continue;
      if (this.metres(v.coord, coord) > tol) continue;
      const key = `${v.layerId}/${v.featureId}/${v.path.join(',')}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ layerId: v.layerId, featureId: v.featureId, path: v.path, coord: v.coord });
    }
    return out;
  }

  /** Aristas de otras entidades con los mismos extremos que `a`–`b` (ver `ToolContext.sharedEdges`). */
  sharedEdges(ref: FeatureRef, a: Position, b: Position): SharedEdge[] {
    const layers = this.topologyLayers(ref.layerId);
    if (!layers.length) return [];
    const tol = this.snapper.config.topology.tolerance;
    const box = this.metreBox(a, tol);
    const out: SharedEdge[] = [];
    for (const sg of this.snapper.segmentsIn(layers, box)) {
      if (sg.layerId === ref.layerId && sg.featureId === ref.featureId) continue;
      const same = (this.metres(sg.a, a) <= tol && this.metres(sg.b, b) <= tol) || (this.metres(sg.a, b) <= tol && this.metres(sg.b, a) <= tol);
      if (!same || out.some((e) => e.layerId === sg.layerId && e.featureId === sg.featureId)) continue;
      out.push({ layerId: sg.layerId, featureId: sg.featureId, a: sg.a, b: sg.b, insertPath: [...sg.pathA.slice(0, -1), sg.pathA[sg.pathA.length - 1]! + 1] });
    }
    return out;
  }

  /** Si el vértice de `ref` en `coord` es un nodo compartido con otras entidades. */
  isSharedVertex(ref: FeatureRef, coord: Position): boolean {
    const key = `${ref.layerId}/${ref.featureId}/${coord[0]},${coord[1]}`;
    let v = this.topoCache.get(key);
    if (v === undefined) {
      v = this.sharedVertices(ref, coord).length > 0;
      if (this.topoCache.size > 5000) this.topoCache.clear();
      this.topoCache.set(key, v);
    }
    return v;
  }

  /** Reglas de topología (atajo de `getSnapConfig().topology`). */
  getTopologyConfig(): TopologyConfig {
    return this.snapper.config.topology;
  }

  /** Cambia las reglas de topología (se combinan con las actuales). */
  setTopologyConfig(config: Partial<TopologyConfig>): void {
    this.setSnapConfig({ topology: { ...this.snapper.config.topology, ...config } });
  }

  /** Activa o desactiva la edición topológica (atajo `T`). */
  setTopologyEnabled(enabled: boolean): void {
    this.setTopologyConfig({ enabled });
    this.message('info', tr(enabled ? 'core.topology.on' : 'core.topology.off'));
  }

  // --- Ortogonalidad y guías al dibujar ----------------------------------------------------------

  private orthoMode = false;
  /** Última arista tocada (con snap): referencia de la ortogonalidad y de las guías paralela y perpendicular. */
  private refSegment: { segment: [Position, Position]; layerId: string; featureId: string } | null = null;
  /** Guía que se dibuja mientras se aplica una restricción (del último vértice al punto). */
  private guide: [Position, Position] | null = null;

  /** Ortogonalidad: los tramos nuevos forman ángulos de 90° con el anterior (o con la última arista tocada). Mayús hace lo mismo mientras se pulsa. */
  setOrthoMode(on: boolean): void {
    if (this.orthoMode === on) return;
    this.orthoMode = on;
    this.events.emit('edit-state-changed', this.getEditState());
  }

  getOrthoMode(): boolean {
    return this.orthoMode;
  }

  /**
   * Restricciones al añadir un vértice desde un ancla (dibujo, continuar línea, eje de simetría…):
   * ortogonalidad (con el modo o Mayús) o, si no, las guías: pie de la perpendicular a la arista
   * bajo el cursor y direcciones paralela y perpendicular a la última arista tocada. Devuelve el
   * punto y el snap resultantes, o `null` si no se aplica ninguna.
   */
  private constrain(point: ScreenPoint, lngLat: Position, snap: SnapResult | null, shift: boolean, touch: boolean): { coord: Position; snap: SnapResult | null } | null {
    const a = this.tool.numericAnchor?.();
    if (!a) return null;
    const cfg = this.snapper.config;
    const tol = cfg.tolerancePx * (touch ? 2 : 1);
    const px = (c: Position) => {
      const p = this.projector.project(c);
      return Math.hypot(p.x - point.x, p.y - point.y);
    };
    const onEdge = snap?.segment && (snap.type === 'edge' || snap.type === 'midpoint') ? snap.segment : null;
    if (this.orthoMode || shift) {
      const ref = a.previous ? segmentAngle(a.previous, a.anchor) : this.refSegment ? segmentAngle(...this.refSegment.segment) : 0;
      const r = constrainAngle(a.anchor, snap ? snap.coord : lngLat, ref, 90);
      if (!r) return null;
      let coord = r.coord;
      let res: SnapResult | null = null;
      // Con snap a una arista, el punto de la dirección que la corta; a un vértice, su proyección (alineado con él)
      const hit = onEdge ? rayHitsSegment(a.anchor, r.angle, onEdge[0], onEdge[1]) : null;
      if (hit && px(hit) <= tol * 3) {
        coord = hit;
        res = { ...snap!, coord: hit };
      } else if (snap && !onEdge) coord = projectOnRay(a.anchor, r.angle, snap.coord);
      this.guide = [a.anchor, coord];
      return { coord, snap: res };
    }
    if (!cfg.enabled) return null;
    // Vértices, extremos e intersecciones mandan
    if (snap && !onEdge) return null;
    const types = (layerId: string) => cfg.targets[layerId]?.types ?? cfg.defaultTypes;
    // Pie de la perpendicular a la arista que hay bajo el cursor
    if (onEdge && types(snap!.layerId).includes('perpendicular')) {
      const foot = perpendicularFoot(a.anchor, onEdge[0], onEdge[1]);
      if (foot && px(foot) <= tol) {
        this.guide = [a.anchor, foot];
        return { coord: foot, snap: { ...snap!, type: 'perpendicular', coord: foot, distancePx: px(foot) } };
      }
    }
    // Direcciones paralela y perpendicular a la última arista tocada
    const ref = this.refSegment;
    if (!ref || !this.store.hasLayer(ref.layerId)) return null;
    const allowed = types(ref.layerId);
    const base = segmentAngle(...ref.segment);
    let best: { coord: Position; type: 'parallel' | 'perpendicular'; d: number } | null = null;
    for (const [type, angle] of [['parallel', base], ['perpendicular', base + Math.PI / 2]] as const) {
      if (!allowed.includes(type)) continue;
      let coord = onEdge ? rayHitsSegment(a.anchor, angle, onEdge[0], onEdge[1]) : null;
      if (!coord || px(coord) > tol * 1.5) coord = projectOnRay(a.anchor, angle, lngLat);
      const d = px(coord);
      const fromAnchor = this.projector.project(a.anchor);
      const p = this.projector.project(coord);
      if (d > tol || Math.hypot(p.x - fromAnchor.x, p.y - fromAnchor.y) < tol * 2 || (best && d >= best.d)) continue;
      best = { coord, type, d };
    }
    if (!best) return null;
    this.guide = [a.anchor, best.coord];
    return { coord: best.coord, snap: { coord: best.coord, type: best.type, layerId: ref.layerId, featureId: ref.featureId, distancePx: best.d } };
  }

  /** Aplica la operación en curso de la herramienta activa (botón «Aplicar»). */
  applyOperation(): void {
    this.tool.apply?.();
  }

  /** Descarta la operación en curso de la herramienta activa (botón «Cancelar»). */
  cancelOperation(): void {
    this.tool.cancelOperation?.();
  }

  // --- Servicios WMS ------------------------------------------------------------------------------

  private rasters: RasterLayerInfo[] = [];
  private wmsProxy: string | null = null;
  private wmsProxyMode: 'auto' | 'always' | 'never' = 'auto';

  /** Configura el proxy para servicios WMS sin CORS (`null` para no usar ninguno). */
  setWmsProxy(url: string | null, mode: 'auto' | 'always' | 'never' = this.wmsProxyMode): void {
    this.wmsProxy = url?.trim() || null;
    this.wmsProxyMode = mode;
    this.syncRasters();
  }

  getWmsProxy(): { url: string | null; mode: 'auto' | 'always' | 'never' } {
    return { url: this.wmsProxy, mode: this.wmsProxyMode };
  }

  /**
   * Lee el GetCapabilities de un WMS. Prueba la conexión directa y, si falla (normalmente por CORS)
   * y hay proxy en modo `auto`, a través del proxy. Devuelve las capacidades y si hace falta el proxy.
   */
  connectWms(url: string): Promise<{ capabilities: WmsCapabilities; useProxy: boolean }> {
    return this.readCapabilities(url, capabilitiesUrl, (xml) => {
      // Un WMTS en el diálogo de WMS: avisar de dónde añadirlo
      if (/<(\w+:)?Capabilities[\s>]/.test(xml) && /wmts/i.test(xml.slice(0, 2000))) throw new Error(tr('core.wms.isWmts'));
      return parseWmsCapabilities(xml);
    });
  }

  /** Lee el GetCapabilities de un WMTS (directo o a través del proxy, como en `connectWms`). */
  connectWmts(url: string): Promise<{ capabilities: WmtsCapabilities; useProxy: boolean }> {
    return this.readCapabilities(url, wmtsCapabilitiesUrl, parseWmtsCapabilities);
  }

  private readCapabilities<T>(url: string, toCaps: (url: string) => string, parse: (xml: string) => T): Promise<{ capabilities: T; useProxy: boolean }> {
    return this.withBusy(tr('core.busy.connecting'), async () => {
      let caps: string;
      try {
        caps = toCaps(url);
      } catch {
        throw new Error(tr('core.service.badUrl'));
      }
      const get = async (via: boolean) => {
        const res = await fetch(via ? proxiedUrl(this.wmsProxy!, caps) : caps);
        if (!res.ok) throw new Error(tr('core.service.status', { status: `${res.status} ${res.statusText}`.trim() }));
        return parse(await res.text());
      };
      const canProxy = !!this.wmsProxy && this.wmsProxyMode !== 'never';
      if (canProxy && this.wmsProxyMode === 'always') return { capabilities: await get(true), useProxy: true };
      try {
        return { capabilities: await get(false), useProxy: false };
      } catch (err) {
        // Un fallo de red o de CORS llega como TypeError; un XML que no es del servicio, como Error
        const network = err instanceof TypeError;
        if (!network) throw err;
        if (!canProxy) throw new Error(tr('core.service.unreachable'));
        return { capabilities: await get(true), useProxy: true };
      }
    });
  }

  /** Añade una capa WMS (encima de las demás WMS). Devuelve la capa con su id. */
  addWmsLayer(def: Omit<WmsRasterInfo, 'id' | 'kind' | 'opacity' | 'visible'> & { opacity?: number; visible?: boolean }): WmsRasterInfo {
    const r: WmsRasterInfo = { opacity: 1, visible: true, ...def, id: uid('w'), kind: 'wms' };
    this.rasters = [...this.rasters, r];
    this.rastersChanged();
    return r;
  }

  /** Añade una capa WMTS (encima de las demás capas de imagen). Devuelve la capa con su id. */
  addWmtsLayer(def: Omit<WmtsRasterInfo, 'id' | 'kind' | 'opacity' | 'visible'> & { opacity?: number; visible?: boolean }): WmtsRasterInfo {
    const r: WmtsRasterInfo = { opacity: 1, visible: true, ...def, id: uid('w'), kind: 'wmts' };
    this.rasters = [...this.rasters, r];
    this.rastersChanged();
    return r;
  }

  getRasterLayers(): RasterLayerInfo[] {
    return this.rasters.map((r) => ({ ...r }));
  }

  updateRasterLayer(id: string, patch: Partial<Pick<RasterLayerInfo, 'title' | 'opacity' | 'visible'>>): void {
    this.rasters = this.rasters.map((r) => (r.id === id ? { ...r, ...patch, opacity: Math.max(0, Math.min(1, patch.opacity ?? r.opacity)) } : r));
    this.rastersChanged();
  }

  removeRasterLayer(id: string): void {
    this.rasters = this.rasters.filter((r) => r.id !== id);
    this.rasterErrors.delete(id);
    this.rastersChanged();
  }

  /** Sube (1) o baja (-1) una capa WMS respecto a las demás WMS. */
  moveRasterLayer(id: string, dir: 1 | -1): void {
    const i = this.rasters.findIndex((r) => r.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= this.rasters.length) return;
    const next = [...this.rasters];
    [next[i], next[j]] = [next[j]!, next[i]!];
    this.rasters = next;
    this.rastersChanged();
  }

  zoomToRasterLayer(id: string): void {
    const b = this.rasters.find((r) => r.id === id)?.bbox;
    if (b) this.fitBounds(b);
  }

  // --- MDT propios (GeoTIFF/COG, ASC) -----------------------------------------------------------

  private readonly demManager: DemManager;

  private demStorageFor(options: MapEditorOptions): DemStorage | null {
    const autosave = options.autosave;
    return autosave !== false && typeof indexedDB !== 'undefined' ? new IndexedDbDemStorage(autosave?.key ?? 'default') : null;
  }

  /** MDT cargados (el último, encima: manda donde se solapan). */
  getDems(): DemInfo[] {
    return this.demManager.infos();
  }

  /**
   * Carga MDT de ficheros GeoTIFF/COG o ESRI ASCII Grid (también dentro de un ZIP, con el `.prj`
   * del ASC al lado). Sirven de relieve en la vista 3D, se ven sombreados en el mapa y son la
   * superficie «MDT cargado» de «Subir a cota». `loadFiles` también los acepta.
   */
  loadDems(files: Array<File | InputFile>, opts: { zoom?: boolean } = {}): Promise<DemInfo[]> {
    return this.withBusy(tr('core.busy.dem'), async () => {
      const errors: Array<{ file: string; message: string }> = [];
      const inputs = files.map((f) => ('data' in f ? f : { name: f.name, data: f as Blob }));
      const loaded = await this.loadDemsNow(inputs, errors);
      for (const e of errors) this.message('error', `${e.file}: ${e.message}`);
      if (loaded.length && opts.zoom !== false) this.fitBounds(unionBbox(loaded.map((d) => d.bbox)));
      return loaded;
    });
  }

  private async loadDemsNow(files: Array<DemFile & { prj?: string }>, errors: Array<{ file: string; message: string }>): Promise<DemInfo[]> {
    const out: DemInfo[] = [];
    for (const f of files) {
      try {
        const used = this.demManager.list().reduce((n, d) => n + d.grid.ncols * d.grid.nrows, 0);
        const r = await readDem(f, { ...(f.prj ? { prj: f.prj } : {}), maxCells: DEM_MAX_CELLS - used });
        const range = gridRange(r.grid);
        if (!range.count) throw new Error(tr('core.dem.empty'));
        const info: DemInfo = {
          id: uid('dem'),
          name: f.name.replace(/^.*\//, '').replace(/\.[^.]+$/, ''),
          crs: r.crs,
          bbox: gridBounds(r.grid, r.crs),
          cellSize: cellMeters(r.grid, r.crs),
          ncols: r.grid.ncols,
          nrows: r.grid.nrows,
          min: range.min,
          max: range.max,
          visible: true,
          opacity: 0.6,
          ...(r.reduced ? { reduced: true } : {}),
        };
        await this.demManager.add(info, r.grid);
        out.push(info);
        if (r.reduced) this.message('warning', tr('core.dem.reduced', { name: info.name, cell: formatCell(info.cellSize) }));
        if (r.crsGuessed) this.message('warning', tr('core.dem.crsGuessed', { name: info.name, crs: r.crs }));
      } catch (err) {
        errors.push({ file: f.name, message: err instanceof Error ? err.message : String(err) });
      }
    }
    if (out.length) {
      this.demsChanged();
      this.message('info', out.length === 1 ? tr('core.dem.loadedOne', { name: out[0]!.name, cell: formatCell(out[0]!.cellSize) }) : tr('core.dem.loaded', { count: out.length }));
    }
    return out;
  }

  private async restoreDems(infos: DemInfo[]): Promise<void> {
    const n = await this.demManager.restore(infos);
    if (n) this.demsChanged();
    if (n < infos.length) this.message('warning', tr('core.dem.notRestored', { count: infos.length - n }));
  }

  /** Cambia el nombre, la visibilidad (sombreado y relieve 3D) o la opacidad del sombreado de un MDT. */
  updateDem(id: string, patch: Partial<Pick<DemInfo, 'name' | 'visible' | 'opacity'>>): void {
    if (!this.demManager.get(id)) return;
    this.demManager.update(id, patch);
    this.demsChanged();
  }

  removeDem(id: string): void {
    if (!this.demManager.get(id)) return;
    this.demManager.remove(id);
    this.demsChanged();
  }

  zoomToDem(id: string): void {
    const d = this.demManager.get(id);
    if (d) this.fitBounds(d.info.bbox);
  }

  /** Altura de los MDT cargados en un punto (`null` fuera o sin dato). */
  demHeightAt(lngLat: Position): number | null {
    for (const d of [...this.demManager.list()].reverse()) {
      const h = d.heightAt(lngLat[0]!, lngLat[1]!);
      if (h !== null) return h;
    }
    return null;
  }

  private demsChanged(): void {
    this.view3d.setDemTerrain(this.demManager.terrainSpec());
    this.events.emit('dems-changed', { dems: this.getDems() });
    this.autosaver?.schedule();
  }

  private rastersChanged(): void {
    this.syncRasters();
    this.events.emit('raster-layers-changed', { layers: this.getRasterLayers() });
    this.autosaver?.schedule();
  }

  private syncRasters(): void {
    if (!this.styleReady) return;
    this.renderer.syncRasters(this.rasters, (r) => rasterTileUrl({ ...r, useProxy: r.useProxy || (this.wmsProxyMode === 'always' && !!this.wmsProxy) }, this.wmsProxy));
  }

  // --- Consulta de información (GetFeatureInfo) ----------------------------------------------

  private infoSeq = 0;

  /** Capas WMS/WMTS visibles que se pueden consultar (de arriba abajo). */
  getQueryableRasterLayers(): RasterLayerInfo[] {
    return this.getRasterLayers()
      .filter((r) => r.visible && r.infoUrl)
      .reverse();
  }

  /**
   * Consulta las capas WMS/WMTS visibles en un punto (GetFeatureInfo). Emite `feature-info` al
   * empezar y al terminar, y devuelve los resultados de cada capa (de arriba abajo).
   */
  async identify(lngLat: Position): Promise<FeatureInfoResult[]> {
    const seq = ++this.infoSeq;
    const layers = this.getQueryableRasterLayers();
    const point: Position = [lngLat[0]!, lngLat[1]!];
    // Con una capa del Catastro visible, además se consultan sus servicios de datos
    const catastro = this.getRasterLayers().some((r) => r.visible && isCatastroUrl(r.kind === 'wms' ? r.url : r.template));
    this.infoState = { lngLat: point, results: [], catastro: null };
    this.events.emit('feature-info', { lngLat: point, loading: layers.length > 0 || catastro, results: [], catastro: null });
    if (!layers.length && !catastro) return [];
    const zoom = this.map.getZoom();
    const [results, info] = await Promise.all([Promise.all(layers.map((r) => this.queryRaster(r, point, zoom))), catastro ? this.catastroAt(point) : Promise.resolve(null)]);
    // Una consulta más reciente sustituye a esta
    if (seq === this.infoSeq) {
      this.infoState = { lngLat: point, results, catastro: info };
      this.events.emit('feature-info', { lngLat: point, loading: false, results, catastro: info });
    }
    return results;
  }

  /** Última consulta (para actualizarla al elegir otra parcela o inmueble del Catastro). */
  private infoState: { lngLat: Position; results: FeatureInfoResult[]; catastro: CatastroInfo | null } | null = null;

  /** Texto de un servicio sin CORS: directo y, si el navegador lo bloquea, a través del proxy. */
  private async fetchText(url: string, signal?: AbortSignal): Promise<string> {
    const canProxy = !!this.wmsProxy && this.wmsProxyMode !== 'never';
    const get = async (via: boolean) => {
      const res = await fetch(via ? proxiedUrl(this.wmsProxy!, url) : url, signal ? { signal } : undefined);
      if (!res.ok) {
        const msg = catastroErrorText(await res.text().catch(() => ''));
        throw new Error(msg ?? tr('core.service.status', { status: `${res.status} ${res.statusText}`.trim() }));
      }
      return res.text();
    };
    if (canProxy && this.wmsProxyMode === 'always') return get(true);
    try {
      return await get(false);
    } catch (err) {
      if (!(err instanceof TypeError)) throw err;
      if (!canProxy) throw new Error(tr('core.service.noCors'));
      return get(true);
    }
  }

  /**
   * Catastro en un punto: la parcela (o las cercanas, si el punto cae en una calle), los datos de su
   * inmueble o la lista de inmuebles, sus edificios, la foto de fachada y los enlaces a la Sede.
   */
  async catastroAt(lngLat: Position): Promise<CatastroInfo> {
    const errors: string[] = [];
    let candidates: CatastroInfo['candidates'] = [];
    try {
      let r = parseRcAtPoint(await this.fetchText(rcAtPointUrl(lngLat)));
      if (!r.candidates.length) r = parseRcAtPoint(await this.fetchText(rcNearPointUrl(lngLat)));
      candidates = r.candidates;
      if (!candidates.length) errors.push(r.error ?? tr('core.catastro.noParcel'));
    } catch (err) {
      errors.push(tr('core.catastro.rcError', { error: err instanceof Error ? err.message : String(err) }));
    }
    const info: CatastroInfo = { candidates, rc: null, errors };
    return candidates[0] ? this.catastroDetails(info, candidates[0].rc) : info;
  }

  /** Completa la información del Catastro con la parcela o el inmueble `rc` (14 o 20 caracteres). */
  private async catastroDetails(base: CatastroInfo, rc: string): Promise<CatastroInfo> {
    const parcel = parcelRc(rc);
    const errors = base.errors.filter((e) => e.startsWith('Referencia catastral'));
    const info: CatastroInfo = { candidates: base.candidates, rc: parcel, errors, links: { ficha: sedeFichaUrl(parcel), map: sedeMapUrl(parcel), photo: facadePhotoUrl(parcel) } };
    // Al elegir un inmueble de la lista, se conserva la lista
    if (rc.length > 14 && base.list) info.list = base.list;
    const [data, buildings] = await Promise.allSettled([this.fetchText(propertyDataUrl(rc)), rc.length > 14 && base.buildings ? Promise.resolve(null) : this.fetchText(buildingWfsUrl(parcel))]);
    if (data.status === 'fulfilled') {
      const d = parsePropertyData(data.value);
      if (d.property) info.property = d.property;
      if (d.list) info.list = d.list;
      if (d.error) errors.push(tr('core.catastro.propertyError', { error: d.error }));
    } else errors.push(tr('core.catastro.propertyError', { error: data.reason instanceof Error ? data.reason.message : String(data.reason) }));
    if (buildings.status === 'fulfilled') info.buildings = buildings.value === null ? base.buildings : parseBuildings(buildings.value);
    else errors.push(tr('core.catastro.buildingsError', { error: buildings.reason instanceof Error ? buildings.reason.message : String(buildings.reason) }));
    return info;
  }

  /**
   * Elige otra parcela (de las cercanas) o un inmueble de la lista en el panel del Catastro: vuelve a
   * consultar sus datos y emite `feature-info` con la consulta actualizada.
   */
  async selectCatastro(rc: string): Promise<CatastroInfo | null> {
    const state = this.infoState;
    if (!state?.catastro || !rc) return null;
    const seq = this.infoSeq;
    this.events.emit('feature-info', { lngLat: state.lngLat, loading: true, results: state.results, catastro: state.catastro });
    const info = await this.catastroDetails(state.catastro, rc);
    if (seq !== this.infoSeq) return info;
    this.infoState = { ...state, catastro: info };
    this.events.emit('feature-info', { lngLat: state.lngLat, loading: false, results: state.results, catastro: info });
    return info;
  }

  /**
   * Descarga la geometría de la parcela catastral (WFS INSPIRE) y la añade a la capa «Parcelas del
   * Catastro» (que se crea si no existe), con su referencia y superficie. Devuelve la entidad añadida.
   */
  loadCatastroParcel(rc: string): Promise<FeatureRef | null> {
    return this.withBusy(tr('core.busy.parcel'), async () => {
      const f = parseParcel(await this.fetchText(parcelWfsUrl(rc)));
      if (!f) {
        this.message('warning', tr('core.catastro.noGeometry', { rc: parcelRc(rc) }));
        return null;
      }
      const name = tr('core.catastro.layer');
      let layer = this.store.getLayers().find((l) => l.name === name && l.geometryKind === 'Polygon');
      layer ??= this.createLayer(name, 'Polygon', { fields: [{ name: 'refcat', type: 'string' }, { name: 'superficie', type: 'number' }, { name: 'etiqueta', type: 'string' }], style: { color: '#c2410c' } });
      const existing = this.store.getFeatures(layer.id).find((x) => x.properties['refcat'] === f.properties!['refcat']);
      const ref: FeatureRef = existing
        ? { layerId: layer.id, featureId: existing.id }
        : { layerId: layer.id, featureId: this.store.transact(tr('core.undo.loadParcel'), (tx) => tx.add(layer.id, f.geometry, f.properties ?? {})) };
      this.setActiveLayer(layer.id);
      this.setSelection([ref]);
      const b = f.geometry ? bbox(f.geometry) : null;
      if (b) this.fitBounds(b, 40);
      this.message('info', tr(existing ? 'core.catastro.parcelExists' : 'core.catastro.parcelAdded', { rc: parcelRc(rc), layer: name }));
      return ref;
    });
  }

  // --- Vista 3D --------------------------------------------------------------------------------

  private readonly view3d: View3D;
  private view3dTimer: ReturnType<typeof setTimeout> | null = null;

  /** Vista 3D activa. */
  is3DView(): boolean {
    return this.view3d.isActive();
  }

  get3DSettings(): View3DSettings {
    return this.view3d.getSettings();
  }

  /**
   * Activa o desactiva la vista 3D: relieve del terreno, mapa inclinado y capas con Z dibujadas a su
   * cota (deck.gl, que se carga la primera vez). Devuelve si ha quedado activa.
   */
  async set3DView(on: boolean): Promise<boolean> {
    if (on === this.view3d.isActive()) return on;
    if (!on) {
      this.view3d.disable();
      this.renderer.setDimmed(new Set());
      this.mesh3D.clear();
      this.min3D.clear();
      this.drops3D = { key: '', drops: null, pending: false };
      this.events.emit('view3d-changed', { enabled: false, settings: this.view3d.getSettings() });
      return false;
    }
    try {
      await this.withBusy(tr('core.busy.view3d'), () => this.view3d.enable());
    } catch (err) {
      this.message('error', err instanceof Error && err.message === 'webgl2' ? tr('core.view3d.noWebgl') : tr('core.view3d.loadError', { error: err instanceof Error ? err.message : String(err) }));
      return false;
    }
    this.refresh3D();
    if (!layersWith3D(this.store.getLayers()).length) this.message('info', tr('core.view3d.noZLayers'));
    this.events.emit('view3d-changed', { enabled: true, settings: this.view3d.getSettings() });
    return true;
  }

  /** Cambia el ajuste de la vista 3D (relieve, exageración, líneas verticales, teselas de elevación). */
  set3DSettings(settings: Partial<View3DSettings>): void {
    const prev = this.view3d.getSettings();
    const next = normalizeView3DSettings(settings, prev);
    if (next.terrainUrl !== prev.terrainUrl || next.terrainEncoding !== prev.terrainEncoding || next.terrainMaxZoom !== prev.terrainMaxZoom) {
      this.demManager.baseChanged();
      this.view3d.setDemTerrain(this.demManager.terrainSpec());
    }
    this.view3d.update(next);
    this.refresh3D();
    this.events.emit('view3d-changed', { enabled: this.view3d.isActive(), settings: this.view3d.getSettings() });
  }

  private schedule3D(): void {
    if (!this.view3d.isActive() || this.view3dTimer) return;
    this.view3dTimer = setTimeout(() => {
      this.view3dTimer = null;
      this.refresh3D();
    }, 60);
  }

  /** Capas preparadas para la vista 3D (se rehacen solo al cambiar sus entidades, su estilo o el ajuste). */
  private readonly mesh3D = new Map<string, { key: string; mesh: LayerMesh3D }>();
  /** Cota mínima de cada capa 3D (para la referencia sin terreno). */
  private readonly min3D = new Map<string, { key: string; min: number | null }>();
  /** Contador de cambios de entidades por capa. */
  private readonly rev3D = new Map<string, number>();
  private drops3D: { key: string; drops: BinaryDrops | null; pending: boolean } = { key: '', drops: null, pending: false };
  private groundDirty = false;

  /** Vuelve a dibujar las capas con Z en 3D. */
  private refresh3D(): void {
    if (!this.view3d.isActive()) return;
    const st = this.view3d.getSettings();
    const layers = layersWith3D(this.store.getLayers());
    this.renderer.setDimmed(new Set(layers.map((l) => l.id)));
    const rev = (id: string) => this.rev3D.get(id) ?? 0;
    // Referencia sin terreno: la cota mínima de las capas mostradas
    let base = 0;
    if (!st.terrain) {
      let min = Infinity;
      for (const layer of layers) {
        const key = `${rev(layer.id)}|${layer.defaultZ}`;
        let m = this.min3D.get(layer.id);
        if (m?.key !== key) this.min3D.set(layer.id, (m = { key, min: minZ([{ layer, features: this.store.getFeatures(layer.id) }]) }));
        if (m.min !== null) min = Math.min(min, m.min);
      }
      base = Number.isFinite(min) ? min : 0;
    }
    const opts = { terrain: st.terrain, exaggeration: st.exaggeration, base };
    const meshes = layers.map((layer) => {
      const key = `${rev(layer.id)}|${layer.defaultZ}|${JSON.stringify(layer.style)}|${st.terrain}|${st.exaggeration}|${base}`;
      let m = this.mesh3D.get(layer.id);
      if (m?.key !== key) this.mesh3D.set(layer.id, (m = { key, mesh: buildLayerMesh(layer, this.store.getFeatures(layer.id), opts) }));
      return m.mesh;
    });
    for (const id of [...this.mesh3D.keys()]) if (!layers.some((l) => l.id === id)) this.mesh3D.delete(id);
    // Líneas verticales: se rehacen si cambian las capas o, con relieve, el suelo
    const ground = st.terrain ? (lng: number, lat: number) => this.view3d.groundAt(lng, lat) : () => 0;
    const dropsKey = st.dropLines ? layers.map((l) => this.mesh3D.get(l.id)!.key + l.id).join(';') : '';
    if (dropsKey !== this.drops3D.key || (st.dropLines && (this.groundDirty || this.drops3D.pending))) {
      this.drops3D = st.dropLines ? { key: dropsKey, ...buildDrops(meshes, ground) } : { key: '', drops: null, pending: false };
      this.groundDirty = false;
      // Muestra de puntos para saber si el suelo cambia al cargar el relieve
      const d = this.drops3D.drops;
      const samples: Position[] = [];
      if (st.terrain && d) {
        const n = d.length;
        const step = Math.max(1, Math.floor(n / 16));
        const v = d.attributes.getTargetPosition.value;
        for (let i = 0; i < n && samples.length < 16; i += step) samples.push([v[i * 3]!, v[i * 3 + 1]!]);
      }
      if (st.terrain && this.drops3D.pending) {
        for (const m of meshes) {
          const v = m.dropPoints.length ? m.dropPoints : m.dropEnds;
          if (v.length) samples.push([v[0]!, v[1]!]);
          if (samples.length >= 20) break;
        }
      }
      this.groundSamples = samples;
      this.groundSig = this.groundSignature();
    }
    // Selección, aparte y encima (como mucho 5000 entidades)
    const selected: { layer: LayerInfo; features: EditorFeature[] }[] = [];
    let n = 0;
    for (const r of this.selection) {
      if (n >= 5000) break;
      const layer = layers.find((l) => l.id === r.layerId);
      const f = layer && this.store.getFeature(r.layerId, r.featureId);
      if (!layer || !f) continue;
      let item = selected.find((i) => i.layer === layer);
      if (!item) selected.push((item = { layer, features: [] }));
      item.features.push(f);
      n++;
    }
    const selection = buildScene(selected, {
      terrain: st.terrain,
      exaggeration: st.exaggeration,
      base,
      dropLines: false,
      selected: new Set(this.selection.map((r) => `${r.layerId}/${r.featureId}`)),
      selectedColor: SELECTED_COLOR,
    });
    this.view3d.render(meshes, this.drops3D.drops, selection);
  }

  private groundSamples: Position[] = [];
  private groundSig = '';

  private groundSignature(): string {
    return this.groundSamples.map((p) => this.view3d.groundAt(p[0]!, p[1]!)?.toFixed(1) ?? '-').join(',');
  }

  // --- Fotos de las entidades -----------------------------------------------------------------------

  private photoStore: PhotoStorage | null = null;
  private photoSettings: PhotoSettings | null = null;

  /** Resolución y formato con que se guardan las fotos nuevas. */
  getPhotoSettings(): PhotoSettings {
    this.photoSettings ??= normalizePhotoSettings(this.options.photos || {});
    return { ...this.photoSettings };
  }

  setPhotoSettings(patch: Partial<PhotoSettings>): void {
    this.photoSettings = normalizePhotoSettings(patch, this.getPhotoSettings());
    this.events.emit('photo-settings-changed', this.getPhotoSettings());
  }

  /** Dónde se guardan las fotos: IndexedDB con la clave de la sesión, o en memoria sin autoguardado. */
  private photos(): PhotoStorage {
    if (this.photoStore) return this.photoStore;
    const o = this.options.photos;
    const autosave = this.options.autosave;
    this.photoStore =
      (o && o.storage) ||
      (autosave !== false && typeof indexedDB !== 'undefined' ? new IndexedDbPhotoStorage(autosave?.key ?? 'default') : new MemoryPhotoStorage());
    return this.photoStore;
  }

  /** Campo con las rutas de las fotos (por defecto `fotos`). */
  getPhotoField(): string {
    return (this.options.photos && this.options.photos.field?.trim()) || PHOTO_FIELD;
  }

  /** Rutas de las fotos de una entidad (las del campo de fotos, separadas por `;`). */
  getFeaturePhotos(ref: FeatureRef): string[] {
    const f = this.store.getFeature(ref.layerId, ref.featureId);
    return f ? parsePhotoList(f.properties[this.getPhotoField()]) : [];
  }

  /** Por qué no se pueden añadir o quitar fotos de una entidad (`null` si se puede). */
  getPhotoAvailability(ref: FeatureRef): string | null {
    const layer = this.store.getLayer(ref.layerId);
    if (!layer || !this.store.getFeature(ref.layerId, ref.featureId)) return tr('core.photo.noFeature');
    if (!layer.editable) return tr('core.tool.layerLocked', { tool: tr('core.photo.add'), layer: layer.name });
    const field = layer.fields.find((f) => f.name === this.getPhotoField());
    if (field && field.type !== 'string') return tr('core.photo.fieldType', { field: field.name });
    return null;
  }

  /**
   * Añade fotos a una entidad: se reducen y convierten según `getPhotoSettings()` (2048 px en WebP
   * por defecto), se guardan con un nombre `IMG_fecha_hora.webp` y su ruta (`fotos/…`) se añade al campo de fotos, que
   * se crea si la capa no lo tiene. Es un paso de deshacer. Devuelve las rutas añadidas.
   */
  async addPhotos(ref: FeatureRef, files: readonly Blob[]): Promise<string[]> {
    const reason = this.getPhotoAvailability(ref);
    if (reason) {
      this.message('warning', reason);
      return [];
    }
    if (!files.length) return [];
    const storage = this.photos();
    const settings = this.getPhotoSettings();
    const added = await this.withBusy(tr('core.busy.photos'), async () => {
      const taken = new Set((await storage.list()).map((n) => n.toLowerCase()));
      const out: string[] = [];
      for (const file of files) {
        try {
          const { blob, extension } = await preparePhoto(file, settings);
          const when = file instanceof File && file.lastModified ? new Date(file.lastModified) : new Date();
          const name = newPhotoName(when, taken, extension);
          await storage.put(name, blob);
          taken.add(name.toLowerCase());
          out.push(`${PHOTO_DIR}/${name}`);
        } catch (err) {
          this.message('error', tr('core.photo.saveError', { error: err instanceof Error ? err.message : String(err) }));
        }
      }
      return out;
    });
    // La entidad puede haber cambiado (o desaparecido) mientras se preparaban
    if (!added.length || this.getPhotoAvailability(ref)) return [];
    const field = this.getPhotoField();
    const layer = this.store.getLayer(ref.layerId)!;
    this.store.transact(tr('core.undo.addPhoto'), (tx) => {
      if (!layer.fields.some((f) => f.name === field)) tx.setFields(ref.layerId, [...layer.fields, { name: field, type: 'string' }]);
      tx.setProperties(ref.layerId, ref.featureId, { [field]: formatPhotoList([...this.getFeaturePhotos(ref), ...added]) });
    });
    this.message('info', tr('core.photo.added', { count: added.length }));
    return added;
  }

  /** Quita una foto de una entidad (el fichero se conserva por si se deshace). */
  removePhoto(ref: FeatureRef, path: string): void {
    const reason = this.getPhotoAvailability(ref);
    if (reason) {
      this.message('warning', reason);
      return;
    }
    const list = this.getFeaturePhotos(ref);
    if (!list.includes(path)) return;
    const rest = list.filter((p) => p !== path);
    this.store.transact(tr('core.undo.removePhoto'), (tx) => tx.setProperties(ref.layerId, ref.featureId, { [this.getPhotoField()]: rest.length ? formatPhotoList(rest) : null }));
  }

  /** Imagen de una foto por su ruta (`null` si no está guardada en este navegador). */
  getPhoto(path: string): Promise<Blob | null> {
    return this.photos().get(photoName(path));
  }

  /** Rutas de las fotos de una capa (sin repetir), para exportarlas. */
  getLayerPhotos(layerId: string, scope: 'all' | 'changes' = 'all'): string[] {
    const layer = this.store.getLayer(layerId);
    const field = this.getPhotoField();
    if (!layer?.fields.some((f) => f.name === field)) return [];
    const out = new Set<string>();
    for (const f of this.store.getFeatures(layerId)) {
      if (scope === 'changes' && f.status === 'original') continue;
      for (const p of parsePhotoList(f.properties[field])) out.add(p);
    }
    return [...out];
  }

  /** Guarda las imágenes cargadas con los datos (sueltas o en un ZIP) como fotos. */
  private async storeLoadedImages(images: InputFile[]): Promise<number> {
    const storage = this.photos();
    let n = 0;
    for (const img of images) {
      try {
        await storage.put(photoName(img.name), new Blob([(img.data instanceof Uint8Array ? img.data : new Uint8Array(img.data)).slice()], { type: imageMimeType(img.name) }));
        n++;
      } catch (err) {
        this.message('error', tr('core.photo.saveError', { error: err instanceof Error ? err.message : String(err) }));
      }
    }
    return n;
  }

  /** Mete en un ZIP el fichero exportado y las fotos de la capa (en las rutas de su campo). */
  private async zipWithPhotos(res: ExportResult, paths: string[]): Promise<ExportResult> {
    const zip = res.mimeType === 'application/zip' ? await JSZip.loadAsync(res.data) : new JSZip();
    if (res.mimeType !== 'application/zip') zip.file(res.fileName, res.data);
    const missing: string[] = [];
    const written = new Set<string>();
    for (const p of paths) {
      const target = exportPhotoPath(p);
      if (written.has(target)) continue;
      const blob = await this.getPhoto(p);
      if (!blob) {
        missing.push(photoName(p));
        continue;
      }
      zip.file(target, new Uint8Array(await blob.arrayBuffer()), { compression: 'STORE' });
      written.add(target);
    }
    const warnings = [...res.warnings];
    if (missing.length) warnings.push(tr('core.photo.missing', { count: missing.length, names: missing.slice(0, 5).join(', ') + (missing.length > 5 ? '…' : '') }));
    const data = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    return { fileName: res.fileName.replace(/\.[^.]+$/, '') + '.zip', data, mimeType: 'application/zip', warnings };
  }

  // --- GPS (captura en campo) -----------------------------------------------------------------------

  private gpsSettings: GpsSettings = DEFAULT_GPS_SETTINGS;
  private gpsStatus: GpsStatus = 'off';
  private gpsFix: GpsFix | null = null;
  private gpsError: string | null = null;
  private gpsWatch: number | null = null;
  /** La próxima lectura es la primera desde que se encendió (acerca el mapa). */
  private gpsFirst = false;
  private gpsRecording = false;
  /** Al grabar, el boceto ya tiene algún vértice (si se queda vacío, se ha terminado o cancelado). */
  private gpsRecorded = false;
  private gpsAverage: { fixes: GpsFix[]; total: number } | null = null;
  private gpsWakeLock: { release(): Promise<void> } | null = null;
  private gpsCleanup: Array<() => void> = [];

  /** El navegador tiene geolocalización. */
  isGpsSupported(): boolean {
    return typeof navigator !== 'undefined' && !!navigator.geolocation;
  }

  /**
   * Enciende el GPS: pide permiso al navegador y sigue la posición del dispositivo, que se dibuja con
   * su círculo de precisión. Con `follow` el mapa se mantiene centrado en ella.
   */
  startGps(): void {
    if (this.gpsWatch !== null || this.destroyed) return;
    if (!this.isGpsSupported()) return this.gpsFailed(tr('core.gps.unsupported'));
    if (typeof window !== 'undefined' && window.isSecureContext === false) return this.gpsFailed(tr('core.gps.insecure'));
    this.gpsStatus = 'searching';
    this.gpsError = null;
    this.gpsFix = null;
    this.gpsFirst = true;
    this.gpsWatch = navigator.geolocation.watchPosition(
      (p) => this.onGpsFix(toGpsFix(p)),
      (e) => this.onGpsError(e),
      { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 },
    );
    // Mover el mapa a mano deja de seguir la posición
    const onDrag = () => {
      if (!this.gpsSettings.follow) return;
      this.gpsSettings = { ...this.gpsSettings, follow: false };
      this.emitGps();
    };
    // Al volver a la página (la pantalla se apagó) se pide otra vez que no se apague mientras se graba
    const onVisible = () => {
      if (document.visibilityState === 'visible' && this.gpsRecording) void this.keepScreenOn(true);
    };
    this.map.on('dragstart', onDrag);
    document.addEventListener('visibilitychange', onVisible);
    this.gpsCleanup = [() => this.map.off('dragstart', onDrag), () => document.removeEventListener('visibilitychange', onVisible)];
    this.emitGps();
  }

  /** Apaga el GPS (y deja de grabar). */
  stopGps(): void {
    this.setGpsRecording(false);
    this.gpsAverage = null;
    if (this.gpsWatch !== null) navigator.geolocation.clearWatch(this.gpsWatch);
    this.gpsWatch = null;
    this.gpsCleanup.forEach((d) => d());
    this.gpsCleanup = [];
    this.gpsStatus = 'off';
    this.gpsFix = null;
    this.gpsError = null;
    this.renderGps();
    this.emitGps();
  }

  getGpsState(): GpsState {
    return {
      status: this.gpsStatus,
      fix: this.gpsFix,
      error: this.gpsError,
      recording: this.gpsRecording,
      averaging: this.gpsAverage ? { done: this.gpsAverage.fixes.length, total: this.gpsAverage.total } : null,
      settings: { ...this.gpsSettings },
    };
  }

  setGpsSettings(patch: Partial<GpsSettings>): void {
    const follow = patch.follow === true && !this.gpsSettings.follow;
    this.gpsSettings = normalizeGpsSettings(patch, this.gpsSettings);
    if (follow) this.centerOnGps();
    this.emitGps();
  }

  /** Centra el mapa en la posición del GPS y vuelve a seguirla. */
  centerOnGps(): void {
    const fix = this.gpsFix;
    if (!fix) return;
    if (!this.gpsSettings.follow) this.gpsSettings = { ...this.gpsSettings, follow: true };
    this.map.easeTo({ center: fix.lngLat, zoom: Math.max(this.map.getZoom(), 18), duration: 500 });
    this.emitGps();
  }

  /**
   * Por qué ahora no se puede tomar la posición del GPS (`null` si se puede): hace falta el GPS con
   * señal y una herramienta de dibujo (punto, línea o polígono) con su capa.
   */
  getGpsCaptureAvailability(): string | null {
    if (this.gpsStatus === 'off') return tr('core.gps.off');
    if (!this.gpsFix) return tr('core.gps.noFix');
    if (!(this.tool instanceof DrawTool)) return tr('core.gps.chooseTool');
    if (this.gpsAverage) return tr('core.gps.averaging');
    return null;
  }

  /**
   * Toma la posición del GPS: con «Punto» crea un punto; con «Línea» o «Polígono» añade un vértice al
   * boceto. Con promedio, espera a reunir las lecturas indicadas en los ajustes.
   */
  captureGpsPosition(): void {
    const reason = this.getGpsCaptureAvailability();
    if (reason) {
      this.message('warning', reason);
      return;
    }
    if (this.gpsSettings.average > 1) {
      this.gpsAverage = { fixes: [], total: this.gpsSettings.average };
      this.emitGps();
      return;
    }
    this.addGpsPosition(this.gpsFix!);
  }

  /** Cancela la captura con promedio en curso. */
  cancelGpsAverage(): void {
    if (!this.gpsAverage) return;
    this.gpsAverage = null;
    this.emitGps();
  }

  /** Por qué no se puede grabar un recorrido (`null` si se puede): GPS encendido y dibujando una línea o un polígono. */
  getGpsRecordingAvailability(): string | null {
    if (this.gpsStatus === 'off') return tr('core.gps.off');
    if (!(this.tool instanceof DrawTool) || this.tool.kind === 'Point') return tr('core.gps.recordTool');
    return null;
  }

  /**
   * Graba el recorrido: mientras está activo, cada lectura a más de `minDistance` metros del último
   * vértice (y con precisión mejor que `maxAccuracy`) se añade a la línea o el polígono en curso.
   * La pantalla se mantiene encendida (el navegador deja de dar posiciones con ella apagada).
   */
  setGpsRecording(on: boolean): void {
    if (on === this.gpsRecording) return;
    if (on) {
      const reason = this.getGpsRecordingAvailability();
      if (reason) {
        this.message('warning', reason);
        return;
      }
    }
    this.gpsRecording = on;
    this.gpsRecorded = false;
    void this.keepScreenOn(on);
    if (on && this.gpsFix && !this.gpsAverage) this.recordGpsFix(this.gpsFix);
    this.renderGps();
    this.emitGps();
  }

  private gpsFailed(error: string): void {
    this.gpsStatus = 'error';
    this.gpsError = error;
    this.message('error', error);
    this.emitGps();
  }

  private onGpsFix(fix: GpsFix): void {
    if (this.destroyed || this.gpsWatch === null) return;
    this.gpsFix = fix;
    this.gpsStatus = 'active';
    this.gpsError = null;
    if (this.gpsSettings.follow) {
      const zoom = this.gpsFirst ? Math.max(this.map.getZoom(), 18) : this.map.getZoom();
      this.map.easeTo({ center: fix.lngLat, zoom, duration: this.gpsFirst ? 800 : 300 });
    }
    this.gpsFirst = false;
    const avg = this.gpsAverage;
    if (avg) {
      avg.fixes.push(fix);
      if (avg.fixes.length >= avg.total) {
        this.gpsAverage = null;
        const mean = averageFixes(avg.fixes);
        if (mean && this.tool instanceof DrawTool) this.addGpsPosition(mean);
      }
    } else if (this.gpsRecording) {
      this.recordGpsFix(fix);
    }
    this.renderGps();
    this.emitGps();
  }

  private onGpsError(e: GeolocationPositionError): void {
    if (this.gpsWatch === null) return;
    if (e.code === e.PERMISSION_DENIED) {
      this.stopGps();
      this.gpsFailed(tr('core.gps.denied'));
      return;
    }
    // Sin señal o tiempo agotado: el navegador sigue intentándolo
    this.gpsError = tr(e.code === e.TIMEOUT ? 'core.gps.timeout' : 'core.gps.unavailable');
    if (!this.gpsFix) this.gpsStatus = 'error';
    this.emitGps();
  }

  private recordGpsFix(fix: GpsFix): void {
    const tool = this.tool;
    if (!(tool instanceof DrawTool) || tool.kind === 'Point') return;
    if (shouldRecord(tool.lastVertex(), fix, this.gpsSettings)) tool.addPosition(fixPosition(fix, this.gpsUsesAltitude()));
  }

  private addGpsPosition(fix: GpsFix): void {
    const tool = this.tool;
    if (!(tool instanceof DrawTool)) return;
    const accuracy = formatNumber(fix.accuracy, { maximumFractionDigits: 1 });
    if (fix.accuracy > this.gpsSettings.maxAccuracy) this.message('warning', tr('core.gps.lowAccuracy', { accuracy, max: formatNumber(this.gpsSettings.maxAccuracy) }));
    if (!tool.addPosition(fixPosition(fix, this.gpsUsesAltitude()))) return;
    if (tool.kind === 'Point') this.message('info', tr('core.gps.pointAdded', { accuracy }));
  }

  /** La altitud del GPS se guarda como Z si se ha pedido y la capa donde se dibuja es 3D (no se convierte una capa 2D). */
  private gpsUsesAltitude(): boolean {
    const layer = this.activeLayer ? this.store.getLayer(this.activeLayer) : null;
    return this.gpsSettings.useAltitude && !!layer?.source.hasZ;
  }

  /** El boceto se ha terminado o cancelado: deja de grabar. */
  private checkGpsRecording(sketchVertices: number): void {
    if (!this.gpsRecording) return;
    if (sketchVertices > 0) this.gpsRecorded = true;
    else if (this.gpsRecorded) this.setGpsRecording(false);
  }

  private async keepScreenOn(on: boolean): Promise<void> {
    if (!on) {
      const lock = this.gpsWakeLock;
      this.gpsWakeLock = null;
      await lock?.release().catch(() => undefined);
      return;
    }
    const wake = (navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock;
    if (!wake) return;
    try {
      const lock = await wake.request('screen');
      if (this.gpsRecording) {
        await this.gpsWakeLock?.release().catch(() => undefined);
        this.gpsWakeLock = lock;
      } else await lock.release();
    } catch {
      /* sin permiso (p. ej. batería baja): la grabación sigue */
    }
  }

  private renderGps(): void {
    const fix = this.gpsFix;
    if (!fix || this.gpsStatus === 'off') {
      this.renderer.setGps([]);
      return;
    }
    const features: Feature[] = [{ type: 'Feature', geometry: accuracyCircle(fix), properties: { kind: 'gps-accuracy' } }];
    const last = this.tool instanceof DrawTool && this.tool.kind !== 'Point' ? this.tool.lastVertex() : null;
    if (last && this.gpsRecording) features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: [last, fix.lngLat] }, properties: { kind: 'gps-track' } });
    features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: fix.lngLat }, properties: { kind: 'gps-point' } });
    this.renderer.setGps(features);
  }

  private emitGps(): void {
    this.events.emit('gps-changed', this.getGpsState());
  }

  // --- Buscador de lugares ------------------------------------------------------------------------

  private searchOptions: Required<SearchOptions> = { providers: [...SEARCH_PROVIDERS], cartociudadUrl: CARTOCIUDAD_URL, nominatimUrl: NOMINATIM_URL };
  private searchResult: SearchResult | null = null;
  private searchSeq = 0;
  /** Última petición a Nominatim (su política de uso pide como mucho una por segundo). */
  private nominatimAt = 0;

  /** Cambia los servicios que consulta el buscador o sus direcciones. */
  setSearchOptions(opts: SearchOptions): void {
    const providers = (opts.providers ?? this.searchOptions.providers).filter((p) => (SEARCH_PROVIDERS as readonly string[]).includes(p));
    this.searchOptions = {
      providers: [...new Set(providers)],
      cartociudadUrl: opts.cartociudadUrl?.trim() || this.searchOptions.cartociudadUrl,
      nominatimUrl: opts.nominatimUrl?.trim() || this.searchOptions.nominatimUrl,
    };
  }

  getSearchOptions(): Required<SearchOptions> {
    return { ...this.searchOptions, providers: [...this.searchOptions.providers] };
  }

  /**
   * Busca un lugar. Las coordenadas y las referencias catastrales se reconocen en el propio texto;
   * después se consultan CartoCiudad y el NGBE y, solo con `complete` (al pulsar Intro, no al
   * escribir), Nominatim. Los servicios que fallan no impiden ver los resultados de los demás.
   */
  async searchPlaces(text: string, opts: { complete?: boolean; signal?: AbortSignal } = {}): Promise<SearchResponse> {
    const q = text.trim();
    const local: SearchResult[] = [...parseCoordinates(q)];
    const rc = parseCadastralReference(q);
    if (rc) local.push(rc);
    const response: SearchResponse = { results: local, errors: [] };
    // Las coordenadas no se buscan en los servicios; una referencia catastral, tampoco
    if (local.length || q.length < 3) return response;
    const { providers, cartociudadUrl, nominatimUrl } = this.searchOptions;
    const tasks: Array<{ source: SearchProvider; run: Promise<SearchResult[]> }> = [];
    for (const p of ['cartociudad', 'ngbe'] as const) {
      if (providers.includes(p)) tasks.push({ source: p, run: this.fetchText(cartociudadCandidatesUrl(q, p, p === 'ngbe' ? 6 : 10, cartociudadUrl), opts.signal).then((t) => parseCartociudadCandidates(parseJson(t), p)) });
    }
    if (opts.complete && providers.includes('nominatim')) tasks.push({ source: 'nominatim', run: this.nominatim(q, nominatimUrl, opts.signal) });
    const settled = await Promise.allSettled(tasks.map((t) => t.run));
    settled.forEach((r, i) => {
      if (r.status === 'fulfilled') response.results.push(...r.value);
      else if (!(r.reason instanceof DOMException && r.reason.name === 'AbortError')) response.errors.push({ source: tasks[i]!.source, message: r.reason instanceof Error ? r.reason.message : String(r.reason) });
    });
    return response;
  }

  private async nominatim(q: string, base: string, signal?: AbortSignal): Promise<SearchResult[]> {
    const wait = this.nominatimAt + 1000 - Date.now();
    this.nominatimAt = Date.now() + Math.max(0, wait);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    signal?.throwIfAborted();
    const lang = getLocale();
    const res = await fetch(nominatimSearchUrl(q, lang, 8, base), { headers: { Accept: 'application/json' }, ...(signal ? { signal } : {}) }).catch((err: unknown) => {
      if (err instanceof TypeError) throw new Error(tr('core.search.unreachable'));
      throw err;
    });
    if (!res.ok) throw new Error(tr('core.service.status', { status: `${res.status} ${res.statusText}`.trim() }));
    return parseNominatim(parseJson(await res.text()));
  }

  /**
   * Muestra un resultado del buscador en el mapa (marca y, si la tiene, su geometría) y lo encuadra.
   * Las calles, municipios y referencias catastrales se completan antes con su geometría. Devuelve
   * el resultado completado, o `null` si no se ha podido situar.
   */
  async showSearchResult(result: SearchResult): Promise<SearchResult | null> {
    const seq = ++this.searchSeq;
    let r = result;
    if (this.needsGeometry(result)) {
      try {
        r = await this.withBusy(tr('core.busy.locating'), () => this.completeSearchResult(result));
      } catch (err) {
        if (!result.point) {
          if (seq === this.searchSeq) this.message('warning', tr('core.search.locateError', { name: result.name, error: err instanceof Error ? err.message : String(err) }));
          return null;
        }
      }
    }
    {
      if (seq !== this.searchSeq) return null;
      const point = r.point ?? (r.geometry ? representativePoint(r.geometry) : undefined);
      if (!point) {
        this.message('warning', tr('core.search.noLocation', { name: r.name }));
        return null;
      }
      r = { ...r, point };
      this.setSearchResult(r);
      const b = r.geometry && r.geometry.type !== 'Point' ? geometryBbox(r.geometry) : r.bbox && r.source === 'nominatim' && r.bbox[0] !== r.bbox[2] ? r.bbox : undefined;
      if (b && (b[0] !== b[2] || b[1] !== b[3])) this.map.fitBounds(b, { padding: 60, maxZoom: 18, duration: 600 });
      else this.map.easeTo({ center: [point[0]!, point[1]!], zoom: Math.max(this.map.getZoom(), 17), duration: 600 });
      return r;
    }
  }

  /** Si hay que pedir la geometría del resultado: calles, municipios, parcelas catastrales… (los portales y puntos de interés ya traen su posición). */
  private needsGeometry(r: SearchResult): boolean {
    if (r.geometry) return false;
    if (r.source === 'cadastre') return !!r.rc;
    if (r.source !== 'cartociudad' && r.source !== 'ngbe') return false;
    if (!r.ref) return false;
    return !(r.point && POINT_PLACES.has(r.ref.type.toLowerCase()));
  }

  /** Pide la geometría de un resultado que no la trae. */
  private async completeSearchResult(r: SearchResult): Promise<SearchResult> {
    if (r.source === 'cadastre' && r.rc) {
      const parcel = parseParcel(await this.fetchText(parcelWfsUrl(r.rc)));
      if (!parcel?.geometry) throw new Error(tr('core.catastro.noGeometry', { rc: parcelRc(r.rc) }));
      return { ...r, geometry: parcel.geometry, point: representativePoint(parcel.geometry) ?? r.point! };
    }
    if (r.ref) {
      const url = cartociudadFindUrl(r, this.searchOptions.cartociudadUrl);
      if (url) return parseCartociudadFind(parseJson(await this.fetchText(url)), r);
    }
    return r;
  }

  private setSearchResult(r: SearchResult | null): void {
    this.searchResult = r;
    const features: Feature[] = [];
    if (r?.geometry && r.geometry.type !== 'Point') features.push({ type: 'Feature', geometry: r.geometry, properties: { kind: 'search-geometry' } });
    if (r?.point) features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: r.point }, properties: { kind: 'search-point' } });
    this.renderer.setSearch(features);
    this.events.emit('search-result-changed', { result: r });
  }

  /** Lugar mostrado con el buscador (o `null`). */
  getSearchResult(): SearchResult | null {
    return this.searchResult;
  }

  /** Quita del mapa el lugar encontrado. */
  clearSearchResult(): void {
    this.searchSeq++;
    if (this.searchResult) this.setSearchResult(null);
  }

  /** Por qué no se puede añadir el lugar encontrado como punto a la capa activa (`null` si se puede). */
  getAddSearchPointAvailability(): string | null {
    if (!this.searchResult?.point) return tr('core.search.nothing');
    return this.isToolAvailable('draw-point') ? null : this.toolUnavailableReason('draw-point');
  }

  /**
   * Añade el lugar encontrado como punto a la capa activa (de puntos o mixta). Si la capa tiene un
   * campo de texto para el nombre (`nombre`, `name`, `etiqueta`, `label`, `toponimo`…), lo rellena.
   */
  addSearchResultAsPoint(): FeatureRef | null {
    const r = this.searchResult;
    const reason = this.getAddSearchPointAvailability();
    if (reason || !r?.point) {
      this.message('warning', reason ?? tr('core.search.nothing'));
      return null;
    }
    const layer = this.store.getLayer(this.activeLayer!)!;
    const field = layer.fields.find((f) => f.type === 'string' && /^(nombre|name|etiqueta|label|toponimo|topónimo|direccion|dirección|address)$/i.test(f.name));
    const coords: Position = layer.source.hasZ ? [r.point[0]!, r.point[1]!, layer.defaultZ] : [r.point[0]!, r.point[1]!];
    const id = this.store.transact(tr('core.undo.addPlace'), (tx) => tx.add(layer.id, { type: 'Point', coordinates: coords }, field ? { [field.name]: r.name } : {}));
    const ref = { layerId: layer.id, featureId: id };
    this.setSelection([ref]);
    this.message('info', tr('core.search.pointAdded', { name: r.name, layer: layer.name }));
    return ref;
  }

  /** Cierra la consulta de información (quita la marca del mapa). */
  clearFeatureInfo(): void {
    this.infoSeq++;
    this.infoState = null;
    (this.tools.info as InfoTool).clear();
    this.events.emit('feature-info', { lngLat: null, loading: false, results: [], catastro: null });
  }

  private async queryRaster(r: RasterLayerInfo, lngLat: Position, zoom: number): Promise<FeatureInfoResult> {
    const first = await this.queryRasterOnce(r, lngLat, zoom);
    if (r.kind !== 'wms' || !first.rejectedFormat) return first.result;
    // El servicio no acepta el formato elegido (aunque lo anuncie): se prueban los demás y se
    // recuerda el primero que funcione
    for (const f of alternativeInfoFormats(r.infoFormat, r.infoFormats)) {
      const next = await this.queryRasterOnce({ ...r, infoFormat: f }, lngLat, zoom);
      if (next.rejectedFormat) continue;
      if (!next.result.error) {
        const live = this.rasters.find((x) => x.id === r.id);
        if (live) {
          live.infoFormat = f;
          this.rastersChanged();
        }
      }
      return next.result;
    }
    return { ...first.result, error: tr('core.info.noFormat') };
  }

  /** Una consulta; `rejectedFormat` si el servicio ha rechazado el formato pedido. */
  private async queryRasterOnce(r: RasterLayerInfo, lngLat: Position, zoom: number): Promise<{ result: FeatureInfoResult; rejectedFormat?: boolean }> {
    const base = { layerId: r.id, title: r.title, kind: r.kind } as const;
    const url = r.kind === 'wms' ? wmsFeatureInfoUrl(r, lngLat, zoom) : wmtsFeatureInfoUrl(r, lngLat, zoom);
    if (!url) return { result: { ...base, empty: true, error: tr('core.info.notQueryable') } };
    const canProxy = !!this.wmsProxy && this.wmsProxyMode !== 'never';
    const get = async (via: boolean) => {
      const res = await fetch(via ? proxiedUrl(this.wmsProxy!, url) : url);
      if (!res.ok) {
        // Algunos servicios rechazan el formato con un 400 y la excepción en el cuerpo
        const text = await res.text().catch(() => '');
        if (isInfoFormatError(text)) return { body: text, type: 'text/xml' };
        throw new Error(tr('core.service.status', { status: `${res.status} ${res.statusText}`.trim() }));
      }
      return { body: await res.text(), type: res.headers.get('content-type') ?? r.infoFormat ?? '' };
    };
    try {
      let out: { body: string; type: string };
      if (r.useProxy && this.wmsProxy) out = await get(true);
      else {
        try {
          out = await get(false);
        } catch (err) {
          // Sin CORS en la consulta (aunque las imágenes se vean): a través del proxy si lo hay
          if (!(err instanceof TypeError) || !canProxy) throw err;
          out = await get(true);
        }
      }
      const result: FeatureInfoResult = { ...base, ...parseFeatureInfo(out.body, out.type) };
      return isInfoFormatError(out.body) ? { result, rejectedFormat: true } : { result };
    } catch (err) {
      const msg = err instanceof TypeError ? tr('core.info.unreachable') : err instanceof Error ? err.message : String(err);
      return { result: { ...base, empty: true, error: msg } };
    }
  }

  // --- Servicios OGC API Features --------------------------------------------------------------

  /** JSON de un servicio (directo o por el proxy). Si el servidor devuelve HTML, se pide de nuevo con `f=json`. */
  private async getJson(url: string, useProxy: boolean): Promise<unknown> {
    const go = async (u: string) => {
      const res = await fetch(useProxy && this.wmsProxy ? proxiedUrl(this.wmsProxy, u) : u, { headers: { Accept: 'application/geo+json, application/json;q=0.9, */*;q=0.1' } });
      if (!res.ok) throw new Error(tr('core.service.status', { status: `${res.status} ${res.statusText}`.trim() }));
      const type = res.headers.get('Content-Type') ?? '';
      return { json: /json/i.test(type), res };
    };
    let { json, res } = await go(url);
    if (!json) {
      const u = new URL(url);
      u.searchParams.set('f', 'json');
      ({ json, res } = await go(u.toString()));
    }
    try {
      return await res.json();
    } catch {
      throw new Error(tr('core.service.notJson'));
    }
  }

  /**
   * Conecta con un servicio OGC API Features y lista sus colecciones. Como con los WMS, si la
   * conexión directa falla (normalmente por CORS) y hay proxy, se repite a través de él.
   */
  connectOgcFeatures(url: string): Promise<{ service: OgcService; useProxy: boolean }> {
    return this.withBusy(tr('core.busy.connecting'), async () => {
      try {
        new URL(url.trim());
      } catch {
        throw new Error(tr('core.service.badUrl'));
      }
      const canProxy = !!this.wmsProxy && this.wmsProxyMode !== 'never';
      const connect = async () => {
        if (canProxy && this.wmsProxyMode === 'always') return { service: await readOgcService(url, (u) => this.getJson(u, true)), useProxy: true };
        try {
          return { service: await readOgcService(url, (u) => this.getJson(u, false)), useProxy: false };
        } catch (err) {
          if (!(err instanceof TypeError)) throw err;
          if (!canProxy) throw new Error(tr('core.service.unreachable'));
          return { service: await readOgcService(url, (u) => this.getJson(u, true)), useProxy: true };
        }
      };
      const r = await connect();
      this.rebindOgcLayers(r.service);
      return r;
    });
  }

  /**
   * Al volver a conectar con un servicio (p. ej. una nueva sesión del conector PostGIS, cuya URL
   * cambia), las capas cargadas de él antes pasan a usar la nueva dirección para guardar.
   */
  private rebindOgcLayers(service: OgcService): void {
    const origin = (u: unknown) => {
      try {
        return new URL(String(u)).origin;
      } catch {
        return null;
      }
    };
    const names: string[] = [];
    for (const l of this.store.getLayers()) {
      const o = l.source.formatOptions;
      if (l.source.format !== 'ogcapi' || !o || o['service'] === service.url || o['serviceTitle'] !== service.title || origin(o['service']) !== origin(service.url)) continue;
      const c = service.collections.find((x) => x.id === o['collection']);
      if (!c) continue;
      this.store.updateLayer(l.id, { source: { ...l.source, formatOptions: { ...o, service: service.url, itemsUrl: c.itemsUrl, transactionUrl: c.transactionUrl ?? null, primaryKey: c.primaryKey ?? null } } });
      names.push(l.name);
    }
    if (names.length) this.message('info', tr('core.ogc.rebound', { count: names.length, layers: names.map((n) => tr('core.quoted', { text: n })).join(', ') }));
  }

  /** La capa viene de una colección que se puede editar en origen (p. ej. una tabla PostGIS con clave primaria). */
  canSaveToSource(layerId: string): boolean {
    const o = this.store.getLayer(layerId)?.source.formatOptions;
    return typeof o?.['transactionUrl'] === 'string';
  }

  /**
   * Guarda en su origen (la tabla PostGIS, a través del conector) las entidades nuevas, modificadas
   * y borradas de la capa, en una sola transacción. Si otro usuario ha cambiado alguna de esas filas
   * desde que se cargó, no se guarda nada y se lanza un `SaveError` con las entidades en conflicto.
   * Al terminar, las entidades quedan como originales (con el id y la versión nuevos) y esas
   * ediciones ya no se pueden deshacer.
   */
  saveToSource(layerId: string): Promise<{ inserted: number; updated: number; deleted: number }> {
    const layer = this.store.getLayer(layerId);
    const o = layer?.source.formatOptions;
    const url = o?.['transactionUrl'];
    if (!layer || typeof url !== 'string') return Promise.reject(new SaveError(tr('core.save.notSaveable')));
    const pk = typeof o?.['primaryKey'] === 'string' ? o['primaryKey'] : null;
    return this.withBusy(tr('core.busy.saving', { layer: layer.name }), async () => {
      const tx: OgcTransaction = { insert: [], update: [], delete: [] };
      const ids: Record<keyof OgcTransaction, string[]> = { insert: [], update: [], delete: [] };
      const version = (f: Readonly<EditorFeature>) => (f.sourceVersion !== undefined ? { version: f.sourceVersion } : {});
      for (const f of this.store.getFeatures(layerId, { includeDeleted: true })) {
        if (f.status === 'deleted') {
          if (f.sourceId === undefined) continue;
          tx.delete.push({ id: f.sourceId, ...version(f) });
          ids.delete.push(f.id);
        } else if (f.status === 'new' || (f.status === 'modified' && f.sourceId === undefined)) {
          tx.insert.push({ geometry: f.geometry, properties: f.properties });
          ids.insert.push(f.id);
        } else if (f.status === 'modified') {
          tx.update.push({ id: f.sourceId!, ...version(f), geometry: f.geometry, properties: f.properties });
          ids.update.push(f.id);
        }
      }
      const total = ids.insert.length + ids.update.length + ids.delete.length;
      if (!total) {
        // Nada que enviar (p. ej. solo se borraron entidades nuevas): dejar la capa limpia
        this.store.commitChanges(layerId);
        this.message('info', tr('core.save.nothing', { layer: layer.name }));
        return { inserted: 0, updated: 0, deleted: 0 };
      }
      let res: Response;
      try {
        res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(tx) });
      } catch {
        throw new SaveError(tr('core.save.noConnector'));
      }
      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        const error = typeof body['error'] === 'string' ? body['error'] : tr('core.save.status', { status: res.status });
        if (res.status === 401) throw new SaveError(tr('core.save.expired'), [], 'expired');
        if (res.status === 409 && Array.isArray(body['conflicts'])) {
          const conflicts = body['conflicts'] as Array<{ op: 'update' | 'delete'; index: number; deleted: boolean }>;
          const fids = conflicts.map((c) => ids[c.op][c.index]).filter((x): x is string => !!x);
          this.selectFeatures(layerId, fids);
          const gone = conflicts.filter((c) => c.deleted).length;
          throw new SaveError(`${error}${gone ? ` ${tr('core.save.gone', { count: gone })}` : ''} ${tr('core.save.conflict')}`, fids, 'conflict');
        }
        const op = body['op'] as keyof OgcTransaction | undefined;
        const fid = op && typeof body['index'] === 'number' ? ids[op]?.[body['index']] : undefined;
        if (fid) this.selectFeatures(layerId, [fid]);
        throw new SaveError(tr(fid ? 'core.save.failedSelected' : 'core.save.failed', { error }), fid ? [fid] : [], fid ? 'invalid' : 'other');
      }
      const r = body as unknown as OgcTransactionResult;
      const saved: Parameters<FeatureStore['commitChanges']>[1] = {};
      r.inserted.forEach((x, i) => {
        const fid = ids.insert[i];
        if (fid) saved[fid] = { sourceId: x.id, sourceVersion: x.version, ...(pk ? { properties: { [pk]: x.id } } : {}) };
      });
      const byId = new Map(r.updated.map((x) => [String(x.id), x.version]));
      for (const fid of ids.update) {
        const v = byId.get(String(this.store.getFeature(layerId, fid)?.sourceId));
        if (v !== undefined) saved[fid] = { sourceVersion: v };
      }
      this.store.commitChanges(layerId, saved);
      const parts = [r.inserted.length && `${r.inserted.length} nueva${r.inserted.length === 1 ? '' : 's'}`, r.updated.length && `${r.updated.length} modificada${r.updated.length === 1 ? '' : 's'}`, r.deleted && `${r.deleted} borrada${r.deleted === 1 ? '' : 's'}`].filter(Boolean);
      this.message('info', `«${layer.name}» guardada en la base de datos: ${parts.join(', ')}.`);
      return { inserted: r.inserted.length, updated: r.updated.length, deleted: r.deleted };
    });
  }

  private selectFeatures(layerId: string, featureIds: string[]): void {
    const refs = featureIds.filter((id) => this.store.getFeature(layerId, id)?.status !== 'deleted').map((featureId) => ({ layerId, featureId }));
    if (refs.length) this.setSelection(refs);
  }

  /**
   * Carga una colección de un servicio OGC API Features como capa editable. `bbox: 'view'` trae solo
   * la zona visible; `max` limita las entidades (10.000 por defecto). La capa recuerda el servicio,
   * la colección, su CRS de almacenamiento (para descargarla en él) y el id de cada entidad.
   */
  loadOgcCollection(service: Pick<OgcService, 'url' | 'title'>, collection: OgcCollection, opts: { useProxy?: boolean; bbox?: 'view' | [number, number, number, number] | null; max?: number } = {}): Promise<LayerInfo | null> {
    return this.withBusy(tr('core.busy.downloading', { title: collection.title }), async () => {
      const b = this.map.getBounds();
      const bbox = opts.bbox === 'view' ? ([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()] as [number, number, number, number]) : (opts.bbox ?? null);
      const res = await readOgcItems(collection, (u) => this.getJson(u, !!opts.useProxy), { bbox, max: opts.max ?? 10000 });
      if (!res.features.length) {
        this.message('warning', tr(bbox ? 'core.ogc.emptyView' : 'core.ogc.empty', { title: collection.title }));
        return null;
      }
      const imported = readGeoJsonObject({ type: 'FeatureCollection', features: res.features }, collection.title, undefined, 'EPSG:4326');
      // Versión de cada fila (conector PostGIS): para detectar cambios ajenos al guardar
      const versions = new Map(res.features.flatMap((f) => ((f as { version?: unknown }).version !== undefined && f.id !== undefined ? [[String(f.id), String((f as { version?: unknown }).version)]] : [])));
      const info = this.store.addLayer({
        name: collection.title,
        source: {
          ...imported.source,
          format: 'ogcapi',
          crs: collection.storageCrs ?? 'EPSG:4326',
          crsGuessed: false,
          formatOptions: { service: service.url, serviceTitle: service.title, collection: collection.id, itemsUrl: collection.itemsUrl, useProxy: !!opts.useProxy, transactionUrl: collection.transactionUrl ?? null, primaryKey: collection.primaryKey ?? null },
        },
        features: imported.features.map((f) => (f.id !== undefined && versions.has(String(f.id)) ? { ...f, version: versions.get(String(f.id))! } : f)),
        ...(imported.fields ? { fields: imported.fields } : {}),
      });
      this.placeLoaded([info.id]);
      this.setActiveLayer(info.id);
      const n = this.store.featureCount(info.id);
      if (res.truncated) this.message('warning', res.matched != null ? tr('core.ogc.truncated', { title: collection.title, count: n, matched: res.matched }) : tr('core.ogc.truncatedMore', { title: collection.title, count: n }));
      else this.message('info', tr('core.ogc.loaded', { title: collection.title, count: n }));
      if (!bbox) this.fitLayers([info.id]);
      return info;
    });
  }

  // --- Entrada numérica, paralela y zona de influencia ------------------------------------------

  /**
   * Añade el siguiente vértice del dibujo (o de «Continuar línea») a `distance` metros del anterior,
   * con rumbo `azimuthDeg` (grados desde el norte, en sentido horario; con `relative`, giro respecto al
   * tramo anterior, positivo a la derecha). Sin rumbo, usa la dirección
   * hacia el cursor o la del último tramo. Devuelve `false` si ahora no se puede.
   */
  addVertexByDistance(distance: number, azimuthDeg?: number | null, relative = false): boolean {
    const a = this.tool.numericAnchor?.();
    if (!a || !this.tool.addVertex) {
      this.message('warning', tr('core.distance.notDrawing'));
      return false;
    }
    if (!Number.isFinite(distance) || distance <= 0) {
      this.message('warning', tr('core.distance.positive'));
      return false;
    }
    let dir = azimuthDeg ?? a.azimuth;
    if (relative && azimuthDeg !== null && azimuthDeg !== undefined) {
      // Giro respecto al tramo anterior (o a la última arista tocada): positivo a la derecha
      const base = a.previous ? azimuth(a.previous, a.anchor) : this.refSegment ? azimuth(...this.refSegment.segment) : null;
      if (base === null) {
        this.message('warning', tr('core.distance.noPrevious'));
        return false;
      }
      dir = (((base + azimuthDeg) % 360) + 360) % 360;
    }
    if (dir === null || dir === undefined || !Number.isFinite(dir)) {
      this.message('warning', tr('core.distance.noBearing'));
      return false;
    }
    this.tool.addVertex(destination(a.anchor, distance, dir));
    return true;
  }

  /** Rumbo propuesto para el siguiente vértice (o `null`). */
  getNumericAnchor(): { anchor: Position; azimuth: number | null } | null {
    return this.tool.numericAnchor?.() ?? null;
  }

  /** Por qué no se puede desplazar en paralelo la selección (o `null` si se puede). */
  getOffsetAvailability(): string | null {
    if (!this.selection.length) return tr('core.offset.select');
    if (this.selection.some((r) => !this.isEditable(r.layerId))) return tr('core.selection.locked');
    const lines = this.selection.every((r) => {
      const t = this.store.getFeature(r.layerId, r.featureId)?.geometry?.type;
      return t === 'LineString' || t === 'MultiLineString';
    });
    return lines ? null : tr('core.offset.onlyLines');
  }

  /**
   * Paralela de las líneas seleccionadas a `distance` metros (positivo a la izquierda según el sentido
   * de cada línea, negativo a la derecha). Con `keepOriginal` (por defecto) se añaden como entidades
   * nuevas con los mismos atributos; si no, se mueven las originales. Una sola operación al deshacer.
   */
  offsetSelection(opts: { distance: number; keepOriginal?: boolean }): FeatureRef[] {
    const reason = this.getOffsetAvailability() ?? (!Number.isFinite(opts.distance) || opts.distance === 0 ? tr('core.distance.nonZero') : null);
    if (reason) {
      this.message('warning', reason);
      return [];
    }
    const keep = opts.keepOriginal !== false;
    const items = this.selection.map((r) => {
      const f = this.store.getFeature(r.layerId, r.featureId)!;
      return { ref: r, geometry: offsetLine(f.geometry!, opts.distance)!, properties: f.properties };
    });
    const n = items.length;
    return this.applyEdit({
      label: tr('core.undo.offset', { count: n }),
      ...(keep
        ? { add: items.map((i) => ({ layerId: i.ref.layerId, geometry: i.geometry, properties: { ...i.properties } })) }
        : { update: items.map((i) => ({ ...i.ref, geometry: i.geometry })) }),
    });
  }

  /** Por qué no se puede crear la zona de influencia de la selección (o `null` si se puede). */
  getBufferAvailability(): string | null {
    if (!this.selection.length) return tr('core.buffer.select');
    if (this.selection.some((r) => !this.store.getFeature(r.layerId, r.featureId)?.geometry)) return tr('core.selection.noGeometry');
    return null;
  }

  /**
   * Zona de influencia (buffer) de la selección a `distance` metros (negativa solo encoge polígonos).
   * Se guarda en `targetLayerId` (una capa de polígonos editable) o, sin indicarla, en una capa nueva
   * con los campos de origen. `dissolve` funde todo en un solo polígono (sin atributos). Devuelve las
   * entidades creadas (seleccionadas). Las entidades se crean en una sola operación al deshacer.
   */
  bufferSelection(opts: { distance: number; segments?: number; dissolve?: boolean; targetLayerId?: string | null }): FeatureRef[] {
    const reason = this.getBufferAvailability() ?? (!Number.isFinite(opts.distance) || opts.distance === 0 ? tr('core.distance.nonZero') : null);
    if (reason) {
      this.message('warning', reason);
      return [];
    }
    const segments = Math.max(8, Math.min(256, Math.round(opts.segments ?? 32)));
    const feats = this.selection.map((r) => ({ ref: r, f: this.store.getFeature(r.layerId, r.featureId)! }));
    const sourceLayer = this.store.getLayer(feats[0]!.ref.layerId)!;
    let target = opts.targetLayerId ? this.store.getLayer(opts.targetLayerId) : null;
    if (target && (!target.editable || !target.visible || (target.geometryKind !== 'Polygon' && target.geometryKind !== 'Mixed'))) {
      this.message('warning', tr('core.buffer.badTarget', { layer: target.name }));
      return [];
    }
    const results: Array<{ geometry: Geometry; properties: Record<string, unknown> }> = [];
    if (opts.dissolve) {
      const g = bufferDissolved(feats.map((x) => x.f.geometry!), opts.distance, segments);
      if (g) results.push({ geometry: g, properties: {} });
    } else {
      for (const { f } of feats) {
        const g = bufferGeometry(f.geometry!, opts.distance, segments);
        if (g) results.push({ geometry: g, properties: { ...f.properties } });
      }
    }
    if (!results.length) {
      this.message('warning', tr('core.buffer.empty'));
      return [];
    }
    if (!target) {
      const name = tr('core.buffer.layer', { distance: opts.distance, layer: sourceLayer.name });
      target = this.createLayer(name, 'Polygon', { fields: opts.dissolve ? [] : sourceLayer.fields.map((f) => ({ ...f })) });
    }
    const t = target;
    const byName = new Map(t.fields.map((f) => [foldName(f.name), f.name]));
    const props = (p: Record<string, unknown>) => Object.fromEntries(Object.entries(p).flatMap(([k, v]) => (byName.has(foldName(k)) ? [[byName.get(foldName(k))!, v]] : [])));
    return this.applyEdit({
      label: tr('core.undo.buffer', { count: results.length }),
      add: results.map((r) => ({ layerId: t.id, geometry: r.geometry, properties: props(r.properties) })),
    });
  }

  // --- Herramientas CAD sobre la selección -------------------------------------------------------

  /** Selección editable con geometrías de esas familias (o el motivo por el que no vale). */
  private cadSelection(kinds: Array<'Point' | 'LineString' | 'Polygon'>, onlyKey: Parameters<typeof tr>[0]): string | null {
    if (!this.selection.length) return tr('core.select.what', { what: tr('core.select.feature') });
    if (this.selection.some((r) => !this.isEditable(r.layerId))) return tr('core.selection.locked');
    const fam = (t: string | undefined) => (t === 'Point' || t === 'MultiPoint' ? 'Point' : t === 'LineString' || t === 'MultiLineString' ? 'LineString' : t === 'Polygon' || t === 'MultiPolygon' ? 'Polygon' : null);
    const ok = this.selection.every((r) => {
      const f = fam(this.store.getFeature(r.layerId, r.featureId)?.geometry?.type);
      return !!f && kinds.includes(f);
    });
    return ok ? null : tr(onlyKey);
  }

  /** Por qué no se puede ortogonalizar la selección (o `null`). */
  getOrthogonalizeAvailability(): string | null {
    return this.cadSelection(['Polygon', 'LineString'], 'core.cad.ortho.only');
  }

  /**
   * Ortogonaliza (cuadra) los polígonos y líneas seleccionados: todos sus ángulos pasan a ser rectos.
   * Las entidades con ángulos que se alejan más de `maxDeviation` grados de 0° o 90° se dejan como
   * están (se avisa). Una sola operación al deshacer.
   */
  orthogonalizeSelection(maxDeviation = 20): FeatureRef[] {
    const reason = this.getOrthogonalizeAvailability();
    if (reason) {
      this.message('warning', reason);
      return [];
    }
    const update: Array<FeatureRef & { geometry: Geometry }> = [];
    let skipped = 0;
    let why = '';
    for (const r of this.selection) {
      try {
        update.push({ ...r, geometry: orthogonalize(this.store.getFeature(r.layerId, r.featureId)!.geometry!, maxDeviation) });
      } catch (err) {
        skipped++;
        why = err instanceof CadError ? tr(err.key) : String(err);
      }
    }
    if (!update.length) {
      this.message('warning', why);
      return [];
    }
    if (skipped) this.message('warning', tr('core.cad.ortho.skipped', { count: skipped, reason: why }));
    return this.applyEdit({ label: tr('core.undo.orthogonalize', { count: update.length }), update, select: 'keep' });
  }

  /** Por qué no se puede desplazar la selección (o `null`). */
  getMoveByAvailability(): string | null {
    return this.cadSelection(['Point', 'LineString', 'Polygon'], 'core.selection.noGeometry');
  }

  /**
   * Desplaza la selección `distance` metros con rumbo `azimuth` (grados desde el norte, horario). Con
   * `copy`, deja las originales y crea copias con los mismos atributos. Una sola operación al deshacer.
   */
  moveSelectionBy(opts: { distance: number; azimuth: number; copy?: boolean }): FeatureRef[] {
    const reason = this.getMoveByAvailability() ?? (!Number.isFinite(opts.distance) || opts.distance <= 0 ? tr('core.distance.positive') : !Number.isFinite(opts.azimuth) ? tr('core.distance.noBearing') : null);
    if (reason) {
      this.message('warning', reason);
      return [];
    }
    const b = this.selection.map((r) => bbox(this.store.getFeature(r.layerId, r.featureId)!.geometry)).filter((x): x is NonNullable<typeof x> => !!x);
    const lat = b.reduce((sum, e) => sum + (e[1] + e[3]) / 2, 0) / Math.max(1, b.length);
    const [dx, dy] = mercatorOffset(opts.distance, opts.azimuth, lat);
    const items = this.selection.map((r) => {
      const f = this.store.getFeature(r.layerId, r.featureId)!;
      return { ref: r, geometry: translateMercator(f.geometry!, dx, dy), properties: f.properties };
    });
    return this.applyEdit({
      label: tr(opts.copy ? 'core.undo.copyBy' : 'core.undo.moveBy', { count: items.length }),
      ...(opts.copy
        ? { add: items.map((i) => ({ layerId: i.ref.layerId, geometry: i.geometry, properties: { ...i.properties } })) }
        : { update: items.map((i) => ({ ...i.ref, geometry: i.geometry })) }),
    });
  }

  /** Por qué no se pueden repartir puntos sobre la selección (o `null`). */
  getPointsAlongAvailability(): string | null {
    return this.cadSelection(['LineString'], 'core.cad.points.onlyLines');
  }

  /**
   * Puntos repartidos sobre las líneas seleccionadas: cada `spacing` metros o en `count` tramos iguales
   * (con o sin los extremos), en una capa de puntos nueva o en `targetLayerId`. Cada punto lleva su
   * distancia desde el inicio de la línea (campo `distancia`) si la capa lo tiene.
   */
  pointsAlongSelection(opts: { spacing?: number; count?: number; endpoints?: boolean; targetLayerId?: string | null }): FeatureRef[] {
    const reason = this.getPointsAlongAvailability();
    if (reason) {
      this.message('warning', reason);
      return [];
    }
    let target = opts.targetLayerId ? this.store.getLayer(opts.targetLayerId) : null;
    if (target && (!target.editable || !target.visible || (target.geometryKind !== 'Point' && target.geometryKind !== 'Mixed'))) {
      this.message('warning', tr('core.cad.points.badTarget', { layer: target.name }));
      return [];
    }
    const points: Array<{ coord: Position; distance: number }> = [];
    try {
      for (const r of this.selection) {
        const g = this.store.getFeature(r.layerId, r.featureId)!.geometry!;
        const parts = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
        for (const coords of parts) points.push(...pointsAlong(coords, { ...(opts.count !== undefined ? { count: opts.count } : { spacing: opts.spacing ?? 0 }), endpoints: !!opts.endpoints }));
      }
    } catch (err) {
      this.message('warning', err instanceof CadError ? tr(err.key) : String(err));
      return [];
    }
    if (!points.length) {
      this.message('warning', tr('core.cad.points.none'));
      return [];
    }
    const source = this.store.getLayer(this.selection[0]!.layerId)!;
    if (!target) target = this.createLayer(tr('core.cad.points.layer', { layer: source.name }), 'Point', { hasZ: source.source.hasZ, fields: [{ name: 'distancia', type: 'number' }] });
    const t = target;
    const field = t.fields.find((f) => foldName(f.name) === 'distancia')?.name;
    return this.applyEdit({
      label: tr('core.undo.pointsAlong', { count: points.length }),
      add: points.map((p) => ({ layerId: t.id, geometry: { type: 'Point', coordinates: p.coord }, properties: field ? { [field]: p.distance } : {} })),
    });
  }

  /** Por qué no se puede simplificar o densificar la selección (o `null`). */
  getSimplifyAvailability(): string | null {
    return this.cadSelection(['LineString', 'Polygon'], 'core.cad.simplify.only');
  }

  /** Simplifica (quita vértices que se apartan menos de `tolerance` metros) o densifica (tramos de `maxLength` metros como mucho) la selección. */
  simplifySelection(opts: { tolerance: number } | { maxLength: number }): FeatureRef[] {
    const densify = 'maxLength' in opts;
    const v = densify ? opts.maxLength : opts.tolerance;
    const reason = this.getSimplifyAvailability() ?? (!Number.isFinite(v) || v <= 0 ? tr('core.distance.positive') : null);
    if (reason) {
      this.message('warning', reason);
      return [];
    }
    let before = 0;
    let after = 0;
    const update = this.selection.flatMap((r) => {
      const g = this.store.getFeature(r.layerId, r.featureId)!.geometry!;
      const out = densify ? densifyGeometry(g, v) : simplifyGeometry(g, v);
      const nb = vertexCount(g);
      const na = vertexCount(out);
      before += nb;
      after += na;
      return na === nb ? [] : [{ ...r, geometry: out }];
    });
    if (!update.length) {
      this.message('info', tr(densify ? 'core.cad.densify.none' : 'core.cad.simplify.none'));
      return [];
    }
    this.message('info', tr(densify ? 'core.cad.densify.done' : 'core.cad.simplify.done', { before, after }));
    return this.applyEdit({ label: tr(densify ? 'core.undo.densify' : 'core.undo.simplify', { count: update.length }), update, select: 'keep' });
  }

  // --- Geoprocesos sobre capas ----------------------------------------------------------------------

  /** Entidades con geometría de una capa (solo las seleccionadas con `selectedOnly`), con su id, nombre y CRS. */
  private processLayer(id: string, selectedOnly = false): ProcessLayer | null {
    const layer = this.store.getLayer(id);
    if (!layer) return null;
    const selected = selectedOnly ? new Set(this.selection.filter((r) => r.layerId === id).map((r) => r.featureId)) : null;
    const features = this.store
      .getFeatures(id)
      .filter((f) => f.geometry && f.status !== 'deleted' && (!selected || selected.has(f.id)))
      .map((f) => ({ id: f.id, geometry: f.geometry!, properties: f.properties }));
    let crs = 'EPSG:4326';
    try {
      crs = resolveCrs(layer.source.crsWkt ?? layer.source.crs);
    } catch {
      // CRS desconocido: las coordenadas se dan en lon/lat
    }
    return { id, name: layer.name, crs, fields: layer.fields, features };
  }

  /**
   * Ejecuta un algoritmo de la caja de procesos (`ALGORITHMS`, como los de QGIS) con los valores de
   * sus parámetros (`ProcessParamValue`, por nombre de parámetro; los que faltan toman el valor
   * por defecto). Según el algoritmo, crea capas nuevas en memoria (con el CRS y la Z de la capa de
   * entrada), cambia la selección, devuelve un informe o edita la capa en su sitio («eliminar», que
   * se deshace de una vez). `signal` lo cancela, `onProgress` recibe la fracción hecha y `name` da
   * nombre a la capa creada. Devuelve `null` si no se ha hecho (con un aviso) o se ha cancelado.
   */
  async runProcess(id: string, values: Record<string, ProcessParamValue>, ctx: ProcessContext & { name?: string } = {}): Promise<ProcessRunResult | null> {
    const warn = (key: CoreKey, params?: Record<string, string | number>) => {
      this.message('warning', tr(key, params));
      return null;
    };
    const alg = getAlgorithm(id);
    if (!alg) return warn('core.process.unknown', { id });
    const params: Record<string, unknown> = {};
    const inputs: LayerInfo[] = [];
    const visible = (d: ParamDef) => !d.showIf || d.showIf.values.includes(params[d.showIf.param]);
    for (const d of alg.params) {
      const label = paramLabel(id, d.name);
      let v: unknown = values[d.name];
      if (!visible(d)) v = undefined;
      const empty = v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);
      if (empty) {
        const def = d.default;
        if (def !== undefined && (d.type !== 'extent' || visible(d))) v = Array.isArray(def) ? [...def] : def;
        else if (!d.optional && visible(d) && d.type !== 'boolean') return warn('core.process.missing', { param: label });
        else {
          params[d.name] = d.type === 'fields' || d.type === 'enums' ? [] : d.type === 'boolean' ? false : null;
          continue;
        }
      }
      switch (d.type) {
        case 'layer':
        case 'layers': {
          const refs = (d.type === 'layers' ? (Array.isArray(v) ? v : [v]) : [v]) as Array<string | { layer: string; selectedOnly?: boolean }>;
          const out: ProcessLayer[] = [];
          for (const ref of refs) {
            const layerId = typeof ref === 'string' ? ref : ref.layer;
            const selectedOnly = typeof ref === 'object' && !!ref.selectedOnly && d.selectable !== false;
            const info = this.store.getLayer(layerId);
            if (!info) return warn('core.layer.missing');
            if (d.editable && (!info.editable || !info.visible)) return warn('core.layer.lockedOrHidden', { layer: info.name });
            const pl = this.processLayer(layerId, selectedOnly)!;
            if (d.geometry) pl.features = pl.features.filter((f) => d.geometry!.includes(familyOf(f.geometry)!));
            if (!pl.features.length && alg.output !== 'edit') {
              if (selectedOnly) return warn('core.process.noSelected', { layer: info.name });
              return warn(d.geometry ? 'core.process.wrongGeometry' : 'core.process.noFeatures', { layer: info.name, types: (d.geometry ?? []).map((g) => tr(`core.process.family.${g}` as CoreKey)).join(' / ') });
            }
            out.push(pl);
            inputs.push(info);
          }
          params[d.name] = d.type === 'layers' ? out : out[0];
          break;
        }
        case 'field':
        case 'fields': {
          const parent = params[d.parent ?? 'INPUT'] as ProcessLayer | null;
          const names = (Array.isArray(v) ? v : [v]).map(String);
          const known = names.filter((n) => parent?.fields.some((f) => f.name === n));
          if (known.length < names.length) return warn('core.process.badField', { param: label, field: names.find((n) => !known.includes(n))! });
          params[d.name] = d.type === 'fields' ? known : known[0];
          break;
        }
        case 'number':
        case 'integer': {
          const n = typeof v === 'number' ? v : Number(String(v).replace(',', '.'));
          if (!Number.isFinite(n) || (d.min !== undefined && n < d.min) || (d.max !== undefined && n > d.max)) return warn('core.process.badNumber', { param: label });
          params[d.name] = d.type === 'integer' ? Math.round(n) : n;
          break;
        }
        case 'boolean':
          params[d.name] = !!v;
          break;
        case 'enum':
          if (!d.options!.includes(String(v))) return warn('core.process.badNumber', { param: label });
          params[d.name] = String(v);
          break;
        case 'enums':
          params[d.name] = (Array.isArray(v) ? v : [v]).map(String).filter((x) => d.options!.includes(x));
          if (!(params[d.name] as string[]).length && !d.optional) return warn('core.process.missing', { param: label });
          break;
        case 'string':
          params[d.name] = String(v);
          break;
        case 'extent': {
          const b = v === 'view' ? this.map.getBounds().toArray().flat() : typeof v === 'string' ? this.layerBounds(v) : (v as number[]);
          if (!b || b.length !== 4 || !b.every(Number.isFinite) || b[0] === b[2] || b[1] === b[3]) return warn('core.process.badExtent');
          params[d.name] = [Math.max(-180, b[0]!), Math.max(-85, b[1]!), Math.min(180, b[2]!), Math.min(85, b[3]!)];
          break;
        }
        case 'terrainconfig':
          params[d.name] = String(v);
          break;
        case 'terrainrows':
          params[d.name] = (Array.isArray(v) ? v : [v]).map(normalizeTerrainRow).filter(Boolean);
          if (!(params[d.name] as unknown[]).length) return warn('core.process.missing', { param: label });
          break;
        case 'crs':
          if (v === 'auto') params[d.name] = 'auto';
          else {
            try {
              params[d.name] = resolveCrs(String(v));
            } catch (err) {
              this.message('warning', (err as Error).message);
              return null;
            }
          }
          break;
      }
    }
    if (id === 'setzfromsurface') return this.drapeProcess(params, ctx);
    if (alg.output === 'edit') {
      const layer = inputs[0]!;
      const res = await this.eliminateSelected(layer, (params['MODE'] as EliminateMode) ?? 'boundary', ctx);
      return res && { kind: 'edit', layer: res.layer, count: res.count, left: res.left ?? 0 };
    }
    let result: AlgorithmResult;
    try {
      result = await alg.run!(params, ctx);
    } catch (err) {
      if (err instanceof ProcessCancelled || (err as Error)?.name === 'AbortError') {
        this.message('info', tr('core.process.cancelled'));
        return null;
      }
      if (!(err instanceof Error)) throw err;
      this.message('warning', err.message);
      return null;
    }
    ctx.onProgress?.(1);
    const title = algorithmTitle(id);
    const first = inputs[0];
    if (result.kind === 'report') return { kind: 'report', report: result.report, title };
    if (result.kind === 'selection') {
      const pl = params[result.layer] as ProcessLayer;
      const ids = new Set(result.indices.map((i) => pl.features[i]!.id!));
      const layerId = pl.id!;
      const current = this.selection.filter((r) => r.layerId === layerId).map((r) => r.featureId);
      const method: SelectionMethod = result.method;
      const chosen = method === 'add' ? [...new Set([...current, ...ids])] : method === 'remove' ? current.filter((f) => !ids.has(f)) : method === 'intersect' ? current.filter((f) => ids.has(f)) : [...ids];
      this.setSelection(chosen.map((featureId) => ({ layerId, featureId })));
      this.message(chosen.length ? 'info' : 'warning', tr('core.process.selected', { count: chosen.length, layer: first?.name ?? '' }));
      return { kind: 'selection', count: chosen.length };
    }
    const outputs = result.kind === 'layer' ? [{ name: '', output: result.output }] : result.layers;
    if (!outputs.some((o) => o.output.features.length)) return warn('core.process.empty');
    const crs = result.kind === 'layer' && result.crs ? result.crs : (first?.source.crs ?? 'EPSG:4326');
    const crsWkt = result.kind === 'layer' && result.crs ? undefined : first?.source.crsWkt;
    const hasZ = result.kind === 'layer' && result.hasZ !== undefined ? result.hasZ : !!first?.source.hasZ;
    const zRule = { hasZ, memory: false, defaultZ: first?.defaultZ ?? 0 };
    const base = ctx.name?.trim() || (first ? tr('core.process.layer', { alg: title, layer: first.name }) : title);
    const created: LayerInfo[] = [];
    for (const o of outputs) {
      if (!o.output.features.length) continue;
      const features = o.output.features.map((f) => ({ geometry: resolveGeometryZ(f.geometry, zRule).geometry, properties: f.properties }));
      created.push(
        this.store.addLayer({
          name: o.name ? `${base} · ${o.name}` : base,
          source: { format: 'memory', crs, ...(crsWkt ? { crsWkt } : {}), hasZ },
          fields: o.output.fields,
          features,
          geometryKind: inferGeometryKind(features.map((f) => f.geometry)),
        }),
      );
    }
    const count = created.reduce((s, l) => s + this.store.getFeatures(l.id).length, 0);
    this.setActiveLayer(created[0]!.id);
    if (created.length === 1) this.message('info', tr('core.process.done', { layer: created[0]!.name, count }));
    else this.message('info', tr('core.process.doneLayers', { count: created.length }));
    return { kind: 'layers', layers: created, count };
  }

  // --- Subir a cota ---------------------------------------------------------------------------------

  private terrainStorage: TerrainConfigStorage | null = null;
  private terrainStore(): TerrainConfigStorage {
    return (this.terrainStorage ??= this.options.terrainConfigs ?? localTerrainStorage());
  }

  /** Configuraciones de terreno guardadas (por nombre). */
  getTerrainConfigs(): TerrainConfig[] {
    return this.terrainStore().load();
  }

  /** Configuración guardada por nombre (sin distinguir mayúsculas). */
  getTerrainConfig(name: string): TerrainConfig | undefined {
    const n = name.trim().toLowerCase();
    return this.getTerrainConfigs().find((c) => c.name.toLowerCase() === n);
  }

  /**
   * Guarda una configuración (sustituye a la del mismo nombre; con `previousName`, renombra).
   * Devuelve la configuración guardada, o `null` si no tiene nombre.
   */
  saveTerrainConfig(config: TerrainConfig, previousName?: string): TerrainConfig | null {
    const c = normalizeTerrainConfig(config);
    if (!c) return null;
    const drop = new Set([c.name.toLowerCase(), ...(previousName ? [previousName.trim().toLowerCase()] : [])]);
    this.writeTerrainConfigs([...this.getTerrainConfigs().filter((x) => !drop.has(x.name.toLowerCase())), c]);
    return c;
  }

  /** Borra una configuración; devuelve si existía. */
  deleteTerrainConfig(name: string): boolean {
    const list = this.getTerrainConfigs();
    const left = list.filter((c) => c.name.toLowerCase() !== name.trim().toLowerCase());
    if (left.length === list.length) return false;
    this.writeTerrainConfigs(left);
    return true;
  }

  /** Configuraciones en JSON (para guardar en un fichero). */
  exportTerrainConfigs(names?: string[]): string {
    const want = names && new Set(names.map((n) => n.toLowerCase()));
    return terrainConfigsToJson(this.getTerrainConfigs().filter((c) => !want || want.has(c.name.toLowerCase())));
  }

  /** Añade las configuraciones de un JSON exportado (las del mismo nombre se sustituyen). Devuelve cuántas. */
  importTerrainConfigs(json: string): number {
    let data: unknown;
    try {
      data = JSON.parse(json);
    } catch {
      throw new Error(tr('core.terrain.badFile'));
    }
    const incoming = normalizeTerrainConfigs(data);
    if (!incoming.length) throw new Error(tr('core.terrain.badFile'));
    const names = new Set(incoming.map((c) => c.name.toLowerCase()));
    this.writeTerrainConfigs([...this.getTerrainConfigs().filter((c) => !names.has(c.name.toLowerCase())), ...incoming]);
    return incoming.length;
  }

  private writeTerrainConfigs(list: TerrainConfig[]): void {
    const configs = normalizeTerrainConfigs(list);
    this.terrainStore().save(configs);
    this.events.emit('terrain-configs-changed', { configs });
  }

  /**
   * Cuántos elementos de una capa cumplen una condición WHERE (para comprobarla antes de guardarla).
   * `layer`: id o nombre. Devuelve el error de la condición, si lo hay, en `error`.
   */
  countWhere(layer: string, where: string): { matched: number; total: number; layer: LayerInfo } | { error: string; layer?: LayerInfo } {
    const info = findLayerByName(this.store.getLayers(), layer);
    if (!info) return { error: tr('core.layer.missing') };
    const total = this.store.getFeatures(info.id).filter((f) => f.geometry).length;
    try {
      return { matched: matchWhere(this.store, info, where).length, total, layer: info };
    } catch (err) {
      if (err instanceof WhereError) return { error: err.message, layer: info };
      throw err;
    }
  }

  private mdtSources = new Map<string, ElevationSource>();
  /** Fuente de altura del MDT (con caché de teselas mientras viva el editor). */
  private mdtSource(kind: MdtSource): ElevationSource {
    if (kind === 'dem') {
      if (!this.demManager.list().length) throw new Error(tr('core.dem.none'));
      return demSource(this.demManager.list());
    }
    const s3 = this.view3d.getSettings();
    const key = kind === 'global' ? `global|${s3.terrainUrl}|${s3.terrainEncoding}|${s3.terrainMaxZoom}` : kind;
    let src = this.mdtSources.get(key);
    if (!src) {
      const fetcher: Fetcher = { text: (url, signal) => this.fetchText(url, signal), blob: (url, signal) => this.fetchBlob(url, signal) };
      src = kind === 'global' ? new TerrainTilesSource(fetcher, { url: s3.terrainUrl, encoding: s3.terrainEncoding, zoom: Math.min(15, s3.terrainMaxZoom) }) : new IgnMdtSource(fetcher, kind === 'ign5' ? 5 : 25);
      this.mdtSources.set(key, src);
    }
    return src;
  }

  /** Binario de un servicio: directo y, si el navegador lo bloquea, a través del proxy. */
  private async fetchBlob(url: string, signal?: AbortSignal): Promise<Blob> {
    const canProxy = !!this.wmsProxy && this.wmsProxyMode !== 'never';
    const get = async (via: boolean) => {
      const res = await fetch(via ? proxiedUrl(this.wmsProxy!, url) : url, signal ? { signal } : undefined);
      if (!res.ok) throw new Error(tr('core.service.status', { status: `${res.status} ${res.statusText}`.trim() }));
      return res.blob();
    };
    if (canProxy && this.wmsProxyMode === 'always') return get(true);
    try {
      return await get(false);
    } catch (err) {
      if (!(err instanceof TypeError) || !canProxy) throw err;
      return get(true);
    }
  }

  /** «Subir a cota» desde `runProcess` (parámetros ya resueltos). */
  private async drapeProcess(p: Record<string, unknown>, ctx: ProcessContext & { name?: string }): Promise<DrapeRunResult | null> {
    const host: DrapeHost = {
      getLayers: () => this.store.getLayers(),
      getFeatures: (id) => this.store.getFeatures(id),
      getSelection: () => this.selection,
      terrainConfig: (name) => this.getTerrainConfig(name),
      mdt: (kind) => this.mdtSource(kind),
      applyEdit: (ops) => this.applyEdit(ops),
      addLayer: (input) => {
        const zRule = { hasZ: true, memory: false, defaultZ: 0 };
        const features = input.features.map((f) => ({ geometry: resolveGeometryZ(f.geometry, zRule).geometry, properties: f.properties }));
        return this.store.addLayer({
          name: input.name,
          source: { format: 'memory', crs: input.crs, ...(input.crsWkt ? { crsWkt: input.crsWkt } : {}), hasZ: true },
          fields: input.fields,
          features,
          geometryKind: inferGeometryKind(features.map((f) => f.geometry)),
        });
      },
      message: (level, text) => this.message(level, text),
    };
    const run = () =>
      runDrape(
        host,
        {
          target: p['TARGET'] === 'layers' ? 'layers' : 'selection',
          layers: (p['INPUT'] as ProcessLayer[] | null) ?? null,
          surface: p['SURFACE'] as DrapeSurface,
          config: (p['CONFIG'] as string | null) ?? null,
          rows: (p['ROWS'] as TerrainRow[] | null) ?? null,
          maxEdge: (p['MAX_EDGE'] as number | null) ?? 0,
          fallback: ((p['FALLBACK'] as TerrainFallback | null) ?? 'none'),
          offset: (p['OFFSET'] as number | null) ?? 0,
          onlyMissing: !!p['ONLY_MISSING'],
          follow: !!p['FOLLOW_TERRAIN'],
          output: p['OUTPUT'] === 'copy' ? 'copy' : 'edit',
          triangles: !!p['TRIANGLES'],
          ...(ctx.name ? { name: ctx.name } : {}),
        },
        ctx,
      );
    try {
      const res = await run();
      if (res?.layers.length) this.setActiveLayer(res.layers[0]!.id);
      return res;
    } catch (err) {
      if (!(err instanceof Error)) throw err;
      this.message('warning', err.message);
      return null;
    }
  }

  /** «Eliminar polígonos seleccionados»: los funde con el vecino elegido, en la misma capa y en un solo paso. */
  private async eliminateSelected(layer: LayerInfo, mode: EliminateMode, ctx: ProcessContext): Promise<{ layer: LayerInfo; count: number; left?: number } | null> {
    if (!layer.editable || !layer.visible) {
      this.message('warning', tr('core.layer.lockedOrHidden', { layer: layer.name }));
      return null;
    }
    const selected = new Set(this.selection.filter((r) => r.layerId === layer.id).map((r) => r.featureId));
    const feats = this.store.getFeatures(layer.id).filter((f) => f.geometry && f.status !== 'deleted');
    const remove = feats.filter((f) => selected.has(f.id) && (f.geometry!.type === 'Polygon' || f.geometry!.type === 'MultiPolygon'));
    if (!remove.length) {
      this.message('warning', tr('core.process.eliminate.select', { layer: layer.name }));
      return null;
    }
    const keep = feats.filter((f) => !selected.has(f.id));
    let res: Awaited<ReturnType<typeof eliminatePolygons>>;
    try {
      res = await eliminatePolygons(
        keep.map((f) => ({ id: f.id, geometry: f.geometry! })),
        remove.map((f) => ({ id: f.id, geometry: f.geometry! })),
        mode,
        ctx,
      );
    } catch (err) {
      if (err instanceof ProcessCancelled) {
        this.message('info', tr('core.process.cancelled'));
        return null;
      }
      throw err;
    }
    ctx.onProgress?.(1);
    if (!res.merged.length) {
      this.message('warning', tr('core.process.eliminate.none'));
      return null;
    }
    this.applyEdit({
      label: tr('core.undo.eliminate', { count: res.merged.length }),
      update: [...res.updated].map(([featureId, geometry]) => ({ layerId: layer.id, featureId, geometry })),
      remove: res.merged.map((featureId) => ({ layerId: layer.id, featureId })),
    });
    this.message(res.left.length ? 'warning' : 'info', tr(res.left.length ? 'core.process.eliminate.partial' : 'core.process.eliminate.done', { count: res.merged.length, left: res.left.length }));
    return { layer: this.store.getLayer(layer.id)!, count: res.merged.length, left: res.left.length };
  }

  /** Por qué no se pueden generar los ejes de la selección (o `null` si se puede). */
  getCenterlineAvailability(): string | null {
    if (!this.selection.length) return tr('core.centerline.select');
    const geoms = this.selection.map((r) => this.store.getFeature(r.layerId, r.featureId)?.geometry);
    if (geoms.some((g) => !g || (g.type !== 'Polygon' && g.type !== 'MultiPolygon'))) return tr('core.centerline.onlyPolygons');
    return null;
  }

  /**
   * Ejes (líneas centrales) de los polígonos seleccionados, para polígonos alargados (calles, ríos…).
   * Se guardan en `targetLayerId` (una capa de líneas editable) o, sin indicarla, en una capa nueva
   * con los campos de origen. `minBranch` (metros) quita las ramas sueltas más cortas (por defecto,
   * 1,5 veces el ancho medio); `mainOnly` deja solo el eje más largo; `extend` (por defecto, sí)
   * prolonga los extremos hasta el borde. Devuelve las entidades creadas, en una sola operación.
   */
  centerlineSelection(opts: { minBranch?: number | null; mainOnly?: boolean; extend?: boolean; merge?: boolean; targetLayerId?: string | null } = {}): FeatureRef[] {
    const reason = this.getCenterlineAvailability() ?? (opts.minBranch != null && !(opts.minBranch >= 0) ? tr('core.centerline.badBranch') : null);
    if (reason) {
      this.message('warning', reason);
      return [];
    }
    const feats = this.selection.map((r) => ({ ref: r, f: this.store.getFeature(r.layerId, r.featureId)! }));
    const sourceLayer = this.store.getLayer(feats[0]!.ref.layerId)!;
    let target = opts.targetLayerId ? this.store.getLayer(opts.targetLayerId) : null;
    if (target && (!target.editable || !target.visible || (target.geometryKind !== 'LineString' && target.geometryKind !== 'Mixed'))) {
      this.message('warning', tr('core.centerline.badTarget', { layer: target.name }));
      return [];
    }
    // Con «merge», los polígonos que se tocan se unen antes (un eje conectado en cruces y T);
    // cada grupo hereda los atributos del primer polígono seleccionado que contiene.
    let units = feats.map(({ f }) => ({ geometry: f.geometry as Polygon | MultiPolygon, properties: f.properties }));
    if (opts.merge && feats.length > 1) {
      const merged = mergePolygons(units.map((u) => u.geometry));
      const parts = merged?.type === 'Polygon' ? [merged.coordinates] : merged?.type === 'MultiPolygon' ? merged.coordinates : [];
      if (parts.length) {
        const sources = units;
        const within = (a: number[] | null, b: number[] | null) => !!a && !!b && a[0]! >= b[0]! - 1e-9 && a[1]! >= b[1]! - 1e-9 && a[2]! <= b[2]! + 1e-9 && a[3]! <= b[3]! + 1e-9;
        units = parts.map((rings) => {
          const geometry: Polygon = { type: 'Polygon', coordinates: rings };
          const box = bbox(geometry);
          const src = sources.find((u) => within(bbox(u.geometry), box)) ?? sources[0]!;
          return { geometry, properties: src.properties };
        });
      }
    }
    const results: Array<{ geometry: Geometry; properties: Record<string, unknown> }> = [];
    for (const u of units) {
      const g = centerline(u.geometry, { minBranch: opts.minBranch ?? null, mainOnly: !!opts.mainOnly, extend: opts.extend !== false });
      if (g) results.push({ geometry: g, properties: { ...u.properties } });
    }
    if (!results.length) {
      this.message('warning', tr('core.centerline.empty'));
      return [];
    }
    if (!target) target = this.createLayer(tr('core.centerline.layer', { layer: sourceLayer.name }), 'LineString', { fields: sourceLayer.fields.map((f) => ({ ...f })) });
    const t = target;
    const byName = new Map(t.fields.map((f) => [foldName(f.name), f.name]));
    const props = (p: Record<string, unknown>) => Object.fromEntries(Object.entries(p).flatMap(([k, v]) => (byName.has(foldName(k)) ? [[byName.get(foldName(k))!, v]] : [])));
    const skipped = units.length - results.length;
    const refs = this.applyEdit({
      label: tr('core.undo.centerline', { count: results.length }),
      add: results.map((r) => ({ layerId: t.id, geometry: r.geometry, properties: props(r.properties) })),
    });
    if (skipped) this.message('warning', tr('core.centerline.skipped', { count: skipped }));
    return refs;
  }

  // --- Copiar y pegar -------------------------------------------------------------------------

  private clipboard: ClipboardData | null = null;

  /**
   * Copia las entidades seleccionadas (geometría y atributos) al portapapeles del editor. También
   * intenta dejarlas como GeoJSON en el portapapeles del sistema. Devuelve cuántas se han copiado.
   */
  copySelection(): number {
    const feats = this.selection.flatMap((r) => {
      const f = this.store.getFeature(r.layerId, r.featureId);
      return f?.geometry && f.status !== 'deleted' ? [{ layerId: r.layerId, geometry: structuredClone(f.geometry), properties: structuredClone(f.properties) }] : [];
    });
    if (!feats.length) {
      this.message('warning', tr('core.copy.select'));
      return 0;
    }
    const layers = [...new Set(feats.map((f) => f.layerId))].map((id) => this.store.getLayer(id)!).filter(Boolean);
    const fields = layers.flatMap((l) => l.fields).filter((f, i, all) => all.findIndex((x) => x.name === f.name) === i);
    this.clipboard = {
      sourceLayerId: layers[0]!.id,
      sourceLayerName: layers.map((l) => l.name).join(', '),
      fields,
      features: feats.map(({ geometry, properties }) => ({ geometry, properties })),
    };
    try {
      const fc = { type: 'FeatureCollection', features: feats.map((f) => ({ type: 'Feature', geometry: f.geometry, properties: f.properties })) };
      void navigator.clipboard?.writeText(JSON.stringify(fc)).catch(() => undefined);
    } catch {
      /* sin acceso al portapapeles del sistema: basta el del editor */
    }
    this.message('info', tr('core.copy.done', { count: feats.length }));
    this.events.emit('clipboard-changed', { count: feats.length });
    return feats.length;
  }

  /** Lo copiado: cuántas entidades, de qué capa y con qué campos (o `null`). */
  getClipboardInfo(): { count: number; layerName: string; fields: string[] } | null {
    const c = this.clipboard;
    return c ? { count: c.features.length, layerName: c.sourceLayerName, fields: c.fields.map((f) => f.name) } : null;
  }

  /** Qué pasaría al pegar en una capa (por defecto la activa): cuántas entidades, motivos y emparejamiento de campos. */
  getPastePlan(targetLayerId: string | null = this.activeLayer): PastePlan {
    return planPaste(this.clipboard, targetLayerId ? this.store.getLayer(targetLayerId) : null);
  }

  /**
   * Pegar desde la interfaz o el teclado: si los campos coinciden pega directamente; si no, emite
   * `paste-mapping-needed` para que la interfaz pregunte. Devuelve el plan.
   */
  requestPaste(): PastePlan {
    const plan = this.getPastePlan();
    if (plan.reason) this.message('warning', plan.reason);
    else if (plan.needsMapping && this.events.listenerCount('paste-mapping-needed') > 0) this.events.emit('paste-mapping-needed', plan);
    else this.paste();
    return plan;
  }

  /**
   * Pega lo copiado en una capa (por defecto la activa), en la misma posición, como entidades nuevas
   * (una sola operación al deshacer). Los atributos se pasan según `mapping` (campo de destino →
   * campo de origen; por defecto, por nombre) y `addFields` añade a la capa campos de origen que no
   * tenía. Las geometrías que la capa no admite no se pegan. Devuelve las entidades nuevas.
   */
  paste(opts: { targetLayerId?: string; mapping?: Record<string, string | null>; addFields?: string[] } = {}): FeatureRef[] {
    const layerId = opts.targetLayerId ?? this.activeLayer;
    const plan = this.getPastePlan(layerId);
    const layer = layerId ? this.store.getLayer(layerId) : null;
    if (plan.reason || !layer || !this.clipboard) {
      if (plan.reason) this.message('warning', plan.reason);
      return [];
    }
    const mapping = opts.mapping ?? plan.mapping;
    const added = (opts.addFields ?? []).filter((n) => !layer.fields.some((f) => f.name === n));
    const newFields = this.clipboard.fields.filter((f) => added.includes(f.name));
    const feats = this.clipboard.features.filter((f) => acceptsGeometry(layer.geometryKind, f.geometry)).map((f) => ({ geometry: this.finalizeGeometry(layer.id, structuredClone(f.geometry)), properties: mapProperties(f.properties, mapping, added) }));
    const refs: FeatureRef[] = [];
    this.store.transact(tr('core.undo.paste', { count: feats.length }), (tx) => {
      if (newFields.length) tx.setFields(layer.id, [...layer.fields, ...newFields]);
      for (const f of feats) refs.push({ layerId: layer.id, featureId: tx.add(layer.id, f.geometry, f.properties) });
    });
    this.setSelection(refs);
    const skipped = plan.rejected ? ` ${tr('core.paste.rejected', { count: plan.rejected })}` : '';
    this.message(plan.rejected ? 'warning' : 'info', `${tr('core.paste.done', { count: refs.length, layer: layer.name })}${skipped}.`);
    return refs;
  }

  // --- Acciones sobre la selección y cambios agrupados ------------------------------------------

  private commandContext(): CommandContext {
    return { store: this.store, selection: this.getSelection(), isEditable: (id) => this.isEditable(id) };
  }

  /** Acciones sobre la selección (invertir línea…), con si se pueden ejecutar ahora y, si no, por qué. */
  getCommands(): CommandState[] {
    const ctx = this.commandContext();
    return COMMANDS.map((c) => {
      const reason = c.availability(ctx);
      return { id: c.id, label: c.label, description: c.description, available: reason === null, reason };
    });
  }

  /** Ejecuta una acción sobre la selección (una transacción). Si no se puede, avisa del motivo y devuelve `false`. */
  runCommand(id: CommandId): boolean {
    const cmd = COMMANDS.find((c) => c.id === id);
    if (!cmd) return false;
    const ctx = this.commandContext();
    const reason = cmd.availability(ctx);
    if (reason) {
      this.message('warning', `${cmd.label}: ${reason}`);
      return false;
    }
    this.applyEdit(cmd.run(ctx));
    return true;
  }

  private commandsKey = '';

  /** Avisa si cambia la disponibilidad de las acciones (al cambiar la selección o las entidades). */
  private refreshCommands(): void {
    const commands = this.getCommands();
    const key = commands.map((c) => `${c.id}:${c.reason ?? ''}`).join('|');
    if (key === this.commandsKey) return;
    this.commandsKey = key;
    this.events.emit('commands-changed', { commands });
  }

  /**
   * Aplica los cambios de una operación en una única transacción (se deshace de una vez): geometrías
   * que cambian, entidades nuevas y entidades borradas. La Z se completa según cada capa. Devuelve
   * las entidades cambiadas y nuevas, que quedan seleccionadas salvo con `select: 'keep'`.
   */
  applyEdit(ops: EditOps): FeatureRef[] {
    return this.applyEditWith(ops, false);
  }

  /** `applyEdit`; con `node`, crea además los nodos en los cruces (ediciones de las herramientas). */
  private applyEditWith(ops: EditOps, node: boolean): FeatureRef[] {
    if (isEmptyOps(ops)) return [];
    const layers = new Set([...(ops.update ?? []), ...(ops.add ?? []), ...(ops.remove ?? [])].map((x) => x.layerId));
    const locked = [...layers].map((id) => this.store.getLayer(id)).find((l) => !l || !l.editable || !l.visible);
    if (locked !== undefined) {
      this.message('warning', locked ? tr('core.layer.lockedOrHidden', { layer: locked.name }) : tr('core.layer.missing'));
      return [];
    }
    const updates = (ops.update ?? []).map((u) => ({ ...u, geometry: this.finalizeGeometry(u.layerId, u.geometry) }));
    const adds = (ops.add ?? []).map((a) => ({ ...a, geometry: this.finalizeGeometry(a.layerId, a.geometry) }));
    const removed = ops.remove ?? [];
    if (removed.length) this.setSelection(this.selection.filter((r) => !removed.some((x) => sameRef(x, r))));
    const result: FeatureRef[] = updates.map((u) => ({ layerId: u.layerId, featureId: u.featureId }));
    const store = node ? this.nodingStore() : ops.node ? this.nodingStore([...layers]) : this.store;
    store.transact(ops.label, (tx) => {
      for (const u of updates) tx.setGeometry(u.layerId, u.featureId, u.geometry);
      for (const a of adds) result.push({ layerId: a.layerId, featureId: tx.add(a.layerId, a.geometry, a.properties ?? {}) });
      for (const r of removed) tx.delete(r.layerId, r.featureId);
    });
    if ((ops.select ?? 'result') === 'result') this.setSelection(result);
    return result;
  }

  /** Termina la línea o el polígono en curso. */
  finishSketch(): void {
    if (this.tool instanceof DrawTool) this.tool.finish();
  }

  /** Quita el último vértice de la línea o el polígono en curso. */
  undoSketchVertex(): void {
    this.tool.removeLast?.();
  }

  /** Descarta la línea o el polígono en curso. */
  cancelSketch(): void {
    if (this.tool instanceof DrawTool) this.tool.cancel();
  }

  /** Borra el vértice activo (tocado) de la entidad seleccionada. */
  deleteActiveVertex(): void {
    if (this.tool instanceof SelectTool) this.tool.deleteActiveVertex();
  }

  // --- Vértices (tabla de vértices y API) --------------------------------------------------------

  /** Geometría editable de una entidad (copia que se puede modificar), o `null` con aviso si la capa está bloqueada. */
  private isPointFeature(layerId: string, featureId: string): boolean {
    const t = this.store.getFeature(layerId, featureId)?.geometry?.type;
    return t === 'Point' || t === 'MultiPoint';
  }

  private editableFeature(layerId: string, featureId: string): { layer: LayerInfo; geometry: Geometry } | null {
    const layer = this.store.getLayer(layerId);
    const feature = this.store.getFeature(layerId, featureId);
    if (!layer || !feature?.geometry || feature.status === 'deleted') return null;
    if (!layer.editable) {
      this.message('warning', tr('core.layer.locked', { layer: layer.name }));
      return null;
    }
    return { layer, geometry: feature.geometry };
  }

  /**
   * Cambia las coordenadas de un vértice. `x` e `y` están en el sistema `crs` (por defecto WGS84, es decir
   * lon/lat) y solo se modifica lo indicado: lo demás conserva su valor. Es una única transacción (se puede
   * deshacer). Devuelve `false` si no se aplica.
   */
  updateVertex(layerId: string, featureId: string, path: number[], patch: { x?: number; y?: number; z?: number }, crs = 'EPSG:4326'): boolean {
    const target = this.editableFeature(layerId, featureId);
    if (!target) return false;
    const current = getVertex(target.geometry, path);
    if (!current) return false;
    if ([patch.x, patch.y, patch.z].some((v) => v !== undefined && !Number.isFinite(v))) {
      this.message('warning', tr('core.vertex.notNumber'));
      return false;
    }
    let next: Position;
    try {
      next = [...transformPosition(current, 'EPSG:4326', crs)];
      if (patch.x !== undefined) next[0] = patch.x;
      if (patch.y !== undefined) next[1] = patch.y;
      next = [...transformPosition(next, crs, 'EPSG:4326')];
    } catch (err) {
      this.message('warning', tr('core.vertex.crsError', { crs, error: err instanceof Error ? err.message : String(err) }));
      return false;
    }
    if (patch.z !== undefined) next[2] = patch.z;
    else if (current.length > 2) next[2] = current[2]!;
    if (!Number.isFinite(next[0]) || !Number.isFinite(next[1]) || Math.abs(next[1]!) > 90 || Math.abs(next[0]!) > 180) {
      this.message('warning', tr('core.vertex.outOfRange'));
      return false;
    }
    // Sin cambio real (< 0,1 mm): no marcar la entidad como modificada
    const same = Math.abs(next[0]! - current[0]!) < 1e-9 && Math.abs(next[1]! - current[1]!) < 1e-9 && (next[2] ?? 0) === (current[2] ?? 0) && next.length === current.length;
    if (same) return true;
    setVertex(target.geometry, path, next);
    const geometry = this.finalizeGeometry(layerId, target.geometry);
    this.store.transact(tr('core.undo.editVertex'), (tx) => tx.setGeometry(layerId, featureId, geometry));
    return true;
  }

  /** Borra un vértice (una transacción). Falla con aviso si la geometría quedaría con muy pocos vértices. */
  deleteVertex(layerId: string, featureId: string, path: number[]): boolean {
    const target = this.editableFeature(layerId, featureId);
    if (!target) return false;
    if (!removeVertex(target.geometry, path)) {
      this.message('warning', tr('core.vertex.tooFew'));
      return false;
    }
    const geometry = this.finalizeGeometry(layerId, target.geometry);
    this.store.transact(tr('core.undo.deleteVertex'), (tx) => tx.setGeometry(layerId, featureId, geometry));
    if (this.tool instanceof SelectTool) this.tool.focusVertex(null);
    return true;
  }

  /** Inserta un vértice en el punto medio del segmento que sigue al indicado. Devuelve la ruta del nuevo vértice. */
  insertVertexAfter(layerId: string, featureId: string, path: number[]): number[] | null {
    const target = this.editableFeature(layerId, featureId);
    if (!target) return null;
    const segment = getSegments(target.geometry).find((s) => samePath(s.pathA, path));
    if (!segment) {
      this.message('warning', tr('core.vertex.noNext'));
      return null;
    }
    insertVertex(target.geometry, segment.insertPath, lerpCoord(segment.a, segment.b, 0.5, true));
    const geometry = this.finalizeGeometry(layerId, target.geometry);
    this.store.transact(tr('core.undo.insertVertex'), (tx) => tx.setGeometry(layerId, featureId, geometry));
    this.focusVertex(layerId, featureId, segment.insertPath);
    return segment.insertPath;
  }

  /**
   * Marca un vértice de una entidad (la selecciona si hace falta), o quita la marca con `path = null`.
   * Con `reveal`, centra el mapa en él si está fuera de la vista.
   */
  focusVertex(layerId: string, featureId: string, path: number[] | null, reveal = false): void {
    const ref = { layerId, featureId };
    if (path && !(this.selection.length === 1 && sameRef(this.selection[0]!, ref))) this.setSelection([ref]);
    if (this.tool instanceof SelectTool) this.tool.focusVertex(path ? ref : null, path ?? undefined);
    if (path && reveal) {
      const geometry = this.store.getFeature(layerId, featureId)?.geometry;
      const v = geometry && getVertex(geometry, path);
      if (v && !this.map.getBounds().contains([v[0]!, v[1]!])) this.map.easeTo({ center: [v[0]!, v[1]!], duration: 300 });
    }
  }

  /**
   * Resalta en el mapa una parte de una entidad (un anillo o una línea, por su prefijo de ruta, como en
   * `describeParts`), o quita el resaltado con `null`. Se quita solo al cambiar la selección o la herramienta.
   */
  highlightPart(layerId: string, featureId: string, prefix: number[] | null): void {
    const next = prefix ? { layerId, featureId, prefix: [...prefix] } : null;
    const cur = this.highlightedPart;
    if (cur === next || (cur && next && cur.layerId === next.layerId && cur.featureId === next.featureId && samePath(cur.prefix, next.prefix))) return;
    this.highlightedPart = next;
    this.redraw();
  }

  /** Encuadra una parte de una entidad (un anillo o una línea, por su prefijo de ruta, como en `describeParts`). */
  zoomToPart(layerId: string, featureId: string, prefix: number[]): void {
    const g = this.store.getFeature(layerId, featureId)?.geometry;
    const part = g ? linearParts(g).find((p) => samePath(p.prefix, prefix)) : undefined;
    const b = part ? bbox({ type: 'LineString', coordinates: part.coords }) : null;
    if (b) this.fitBounds(b, 20); // los anillos interiores pueden ser muy pequeños
  }

  /** Coordenadas de la parte resaltada (para dibujarla). */
  private highlightedCoords(): Position[] | null {
    const h = this.highlightedPart;
    if (!h) return null;
    const g = this.store.getFeature(h.layerId, h.featureId)?.geometry;
    if (!g) return null;
    const part = linearParts(g).find((p) => samePath(p.prefix, h.prefix));
    return part && part.coords.length > 1 ? part.coords : null;
  }

  /** Acerca el mapa a un vértice (como mínimo al zoom 17). */
  zoomToVertex(layerId: string, featureId: string, path: number[]): void {
    const geometry = this.store.getFeature(layerId, featureId)?.geometry;
    const v = geometry && getVertex(geometry, path);
    if (v) this.map.easeTo({ center: [v[0]!, v[1]!], zoom: Math.max(this.map.getZoom(), 17), duration: 400 });
  }

  // --- Validación de geometrías --------------------------------------------------------------

  getValidationConfig(): ValidationConfig {
    return structuredClone(this.validator.config);
  }

  /** Cambia tolerancias o reglas. Si ya se había validado, se repite la validación con la nueva configuración. */
  async setValidationConfig(patch: Partial<ValidationConfig>): Promise<void> {
    const cur = this.validator.config;
    this.validator.config = normalizeValidationConfig({ ...cur, ...patch, rules: { ...cur.rules, ...patch.rules } });
    this.events.emit('validation-config-changed', { config: this.getValidationConfig() });
    this.autosaver?.schedule();
    if (this.validator.ran) await this.runValidation(this.validator.targets());
  }

  /**
   * Valida las geometrías (por defecto, de la capa activa). Sustituye la validación anterior y, a
   * partir de ahí, cada edición vuelve a comprobar solo las entidades que cambian.
   */
  async validate(opts: { scope?: ValidationScope; layerIds?: string[] } = {}): Promise<ValidationSummary> {
    const targets = this.validationTargets(opts);
    if (!targets.length) {
      this.message('warning', tr(opts.scope === 'selection' ? 'core.validation.noSelection' : 'core.validation.noLayers'));
      return this.getValidationSummary();
    }
    const summary = await this.runValidation(targets);
    const n = summary.errors + summary.warnings;
    this.message(n ? 'warning' : 'info', n ? tr('core.validation.summary', { errors: tr('core.validation.errors', { count: summary.errors }), warnings: tr('core.validation.warnings', { count: summary.warnings }) }) : tr('core.validation.clean'));
    return summary;
  }

  private validationTargets(opts: { scope?: ValidationScope; layerIds?: string[] }): ValidationTarget[] {
    if (opts.layerIds) return opts.layerIds.filter((id) => this.store.hasLayer(id)).map((layerId) => ({ layerId }));
    const layers = this.store.getLayers();
    switch (opts.scope ?? 'active') {
      case 'all':
        return layers.map((l) => ({ layerId: l.id }));
      case 'visible':
        return layers.filter((l) => l.visible).map((l) => ({ layerId: l.id }));
      case 'selection': {
        const by = new Map<string, string[]>();
        for (const r of this.selection) by.set(r.layerId, [...(by.get(r.layerId) ?? []), r.featureId]);
        return [...by].map(([layerId, featureIds]) => ({ layerId, featureIds }));
      }
      default:
        return this.activeLayer ? [{ layerId: this.activeLayer }] : [];
    }
  }

  private runValidation(targets: ValidationTarget[]): Promise<ValidationSummary> {
    return this.withBusy(tr('core.busy.validating'), async () => {
      await this.validator.run(this.store, targets, () => new Promise((r) => setTimeout(r, 0)));
      this.focusedIssue = null;
      this.emitValidation();
      return this.getValidationSummary();
    });
  }

  getValidationSummary(): ValidationSummary {
    return this.validator.summary();
  }

  /** Incidencias de la última validación (al día con las ediciones posteriores). */
  getIssues(opts: { includeIgnored?: boolean } = {}): ValidationIssue[] {
    return this.validator.list(opts);
  }

  getIssue(id: string): ValidationIssue | null {
    return this.validator.get(id);
  }

  /** Incidencias (no ignoradas) de una entidad. */
  getFeatureIssues(layerId: string, featureId: string): ValidationIssue[] {
    return this.validator.featureIssues(layerId, featureId);
  }

  /** Da una incidencia por buena (o deja de hacerlo). Se recuerda en la sesión. */
  setIssueIgnored(id: string, ignored = true): void {
    if (ignored === this.validator.ignored.has(id)) return;
    if (ignored) this.validator.ignored.add(id);
    else this.validator.ignored.delete(id);
    if (ignored && this.focusedIssue === id) this.focusedIssue = null;
    this.emitValidation();
    this.autosaver?.schedule();
  }

  /** Olvida la validación (las incidencias y sus marcadores; las ignoradas se siguen recordando). */
  clearValidation(): void {
    if (!this.validator.ran) return;
    this.validator.clear();
    this.focusedIssue = null;
    this.emitValidation();
  }

  /** Aplica el arreglo automático de una incidencia. */
  fixIssue(id: string): boolean {
    return this.fixIssues([id]) > 0;
  }

  /** Nombre de una entidad para las opciones de arreglo: capa e id (o área, si es nueva). */
  private featureLabel(ref: FeatureRef): string {
    const layer = this.store.getLayer(ref.layerId);
    const f = this.store.getFeature(ref.layerId, ref.featureId);
    const what = f?.sourceId !== undefined ? `id ${f.sourceId}` : formatArea(areaM2(f?.geometry ?? null));
    return `«${layer?.name ?? ref.layerId} · ${what}»`;
  }

  /**
   * Opciones para arreglar a mano una incidencia de una regla `manual` (solapes y huecos entre
   * polígonos): qué polígono se queda la zona. `disabled` explica por qué no se puede elegir una.
   */
  getIssueFixOptions(id: string): Array<{ label: string; layerId: string; featureId: string; disabled: string | null }> {
    const fix = this.validator.topologyFix(id);
    if (!fix || (fix.rule !== 'polygon-overlap' && fix.rule !== 'polygon-gap')) return [];
    const editable = (r: FeatureRef) => !!this.store.getLayer(r.layerId)?.editable;
    return fix.candidates.map((c, i) => {
      const changed = fix.rule === 'polygon-overlap' ? fix.candidates.filter((_, j) => j !== i) : [c];
      const locked = changed.find((r) => !editable(r));
      return {
        label: fix.rule === 'polygon-overlap' ? tr('core.fix.keepOverlap', { name: this.featureLabel(c) }) : tr('core.fix.giveGap', { name: this.featureLabel(c), border: formatLength((c as { border: number }).border) }),
        layerId: c.layerId,
        featureId: c.featureId,
        disabled: locked ? tr('core.tool.layerLocked', { tool: RULE_INFO[fix.rule].label, layer: this.store.getLayer(locked.layerId)?.name ?? '' }) : null,
      };
    });
  }

  /** Arregla una incidencia `manual` con la opción elegida (de `getIssueFixOptions`), en un solo paso de deshacer. */
  applyIssueFixOption(id: string, index: number): boolean {
    const issue = this.validator.get(id);
    const fix = this.validator.topologyFix(id);
    const option = this.getIssueFixOptions(id)[index];
    if (!issue || !fix || (fix.rule !== 'polygon-overlap' && fix.rule !== 'polygon-gap') || !option || option.disabled) return false;
    const work = new Map<string, { layerId: string; featureId: string; geometry: Geometry; before: string }>();
    const k = (l: string, f: string) => l + '\u0000' + f;
    const ws = {
      get: (layerId: string, featureId: string): Geometry | null => {
        const w = work.get(k(layerId, featureId));
        if (w) return w.geometry;
        const f = this.store.getFeature(layerId, featureId);
        if (!f || f.status === 'deleted' || !f.geometry) return null;
        const geometry = clone(f.geometry);
        work.set(k(layerId, featureId), { layerId, featureId, geometry, before: JSON.stringify(f.geometry) });
        return geometry;
      },
      set: (layerId: string, featureId: string, g: Geometry) => {
        ws.get(layerId, featureId);
        work.get(k(layerId, featureId))!.geometry = g;
      },
    };
    if (!applyPolygonChoice(ws, fix, index, this.snapper.config.topology.tolerance)) {
      this.message('warning', tr('core.validation.fixFailed'));
      return false;
    }
    // Solo cambian las entidades editables (en una capa bloqueada no se insertan los nodos)
    const changes = [...work.values()].filter((w) => JSON.stringify(w.geometry) !== w.before && this.store.getLayer(w.layerId)?.editable);
    if (!changes.length) return false;
    this.store.transact(`Corregir: ${RULE_INFO[issue.rule].label.toLowerCase()}`, (tx) => {
      for (const c of changes) tx.setGeometry(c.layerId, c.featureId, this.finalizeGeometry(c.layerId, c.geometry));
    });
    this.message('info', tr('core.validation.fixed', { count: 1 }));
    return true;
  }

  /**
   * Aplica los arreglos automáticos de varias incidencias en una sola operación (se deshace de una
   * vez). Se saltan las ignoradas, las que no tienen arreglo y las de capas bloqueadas. Devuelve
   * cuántas se han corregido.
   */
  fixIssues(ids: string[]): number {
    const groups = new Map<string, { layerId: string; featureId: string; ids: Set<string> }>();
    const topo: Array<{ issue: ValidationIssue; fix: TopoFix }> = [];
    let locked = 0;
    for (const id of ids) {
      const issue = this.validator.get(id);
      if (!issue || !issue.fixable || issue.ignored || RULE_INFO[issue.rule].manual) continue; // las manuales se arreglan eligiendo una opción
      if (!this.store.getLayer(issue.layerId)?.editable) {
        locked++;
        continue;
      }
      const fix = this.validator.topologyFix(id);
      if (fix) {
        topo.push({ issue, fix });
        continue;
      }
      const key = issue.layerId + '\u0000' + issue.featureId;
      const g = groups.get(key) ?? { layerId: issue.layerId, featureId: issue.featureId, ids: new Set<string>() };
      g.ids.add(id);
      groups.set(key, g);
    }
    if (locked) this.message('warning', `${locked} incidencia${locked === 1 ? '' : 's'} de capas bloqueadas sin corregir.`);
    const changes: Array<{ layerId: string; featureId: string; geometry: Geometry | null; count: number }> = [];
    for (const g of groups.values()) {
      const layer = this.store.getLayer(g.layerId)!;
      const f = this.store.getFeature(g.layerId, g.featureId);
      if (!f || f.status === 'deleted') continue;
      const next = this.validator.fixedGeometry(layer, f, g.ids);
      if (next !== undefined) changes.push({ layerId: g.layerId, featureId: g.featureId, geometry: next, count: g.ids.size });
    }
    const unneeded = topo.length ? this.applyTopologyFixes(topo, changes) : 0;
    if (!changes.length) {
      if (ids.length && !locked) this.message('warning', tr('core.validation.fixFailed'));
      return 0;
    }
    const count = changes.reduce((n, c) => n + c.count, unneeded);
    const first = this.validator.get([...groups.values()][0]?.ids.values().next().value ?? topo[0]?.issue.id ?? '');
    const label = count === 1 && first ? `Corregir: ${RULE_INFO[first.rule].label.toLowerCase()}` : `Corregir ${count} incidencias`;
    const deleted = changes.filter((c) => c.geometry === null);
    if (deleted.length) this.setSelection(this.selection.filter((r) => !deleted.some((d) => d.layerId === r.layerId && d.featureId === r.featureId)));
    this.store.transact(label, (tx) => {
      for (const c of changes) {
        if (c.geometry === null) tx.delete(c.layerId, c.featureId);
        else tx.setGeometry(c.layerId, c.featureId, c.geometry);
      }
    });
    this.message('info', tr('core.validation.fixed', { count }));
    return count;
  }

  /**
   * Arreglos de cruces sin nodo y extremos sueltos: se aplican uno tras otro sobre copias de las
   * geometrías (primero los nodos y luego los extremos y los puntos), y cada uno se recalcula sobre lo que han
   * dejado los anteriores. Añade a `changes` las entidades que cambian (también las de destino).
   */
  private applyTopologyFixes(topo: Array<{ issue: ValidationIssue; fix: TopoFix }>, changes: Array<{ layerId: string; featureId: string; geometry: Geometry | null; count: number }>): number {
    const k = (layerId: string, featureId: string) => layerId + '\u0000' + featureId;
    const work = new Map<string, { layerId: string; featureId: string; geometry: Geometry | null; before: string; change?: (typeof changes)[number] }>();
    for (const c of changes) work.set(k(c.layerId, c.featureId), { layerId: c.layerId, featureId: c.featureId, geometry: c.geometry, before: '', change: c });
    const ws = {
      get: (layerId: string, featureId: string): Geometry | null => {
        const key = k(layerId, featureId);
        let w = work.get(key);
        if (!w) {
          const f = this.store.getFeature(layerId, featureId);
          const geometry = f && f.status !== 'deleted' && this.store.getLayer(layerId)?.editable ? clone(f.geometry) : null;
          w = { layerId, featureId, geometry, before: JSON.stringify(geometry) };
          work.set(key, w);
        }
        return w.geometry;
      },
    };
    const opts = { tolerance: this.snapper.config.topology.tolerance, dangleDistance: this.validator.config.dangleDistance };
    const ordered = [...topo.filter((t) => t.fix.rule === 'missing-node'), ...topo.filter((t) => t.fix.rule !== 'missing-node')];
    const done = new Map<string, number>();
    let extra = 0;
    for (const t of ordered) {
      if (!applyTopoFix(ws, t.issue, t.fix, opts)) continue;
      const key = k(t.issue.layerId, t.issue.featureId);
      done.set(key, (done.get(key) ?? 0) + 1);
    }
    for (const [key, w] of work) {
      const n = done.get(key) ?? 0;
      if (w.change) w.change.count += n;
      else if (w.geometry && JSON.stringify(w.geometry) !== w.before) changes.push({ layerId: w.layerId, featureId: w.featureId, geometry: w.geometry, count: n });
      else extra += n; // ya no hacía falta (otro arreglo del lote la ha resuelto): cuenta como arreglada
    }
    return extra;
  }

  /** Lleva el mapa a una incidencia, selecciona su entidad y la marca (y su vértice, si lo tiene). */
  focusIssue(id: string | null): void {
    const issue = id ? this.validator.get(id) : null;
    this.focusedIssue = issue ? issue.id : null;
    this.renderIssues();
    this.events.emit('issue-focused', { id: this.focusedIssue });
    if (!issue) return;
    const ref = { layerId: issue.layerId, featureId: issue.featureId };
    const f = this.store.getFeature(ref.layerId, ref.featureId);
    if (f && f.status !== 'deleted') {
      if (this.tool.id !== 'select' && this.tool.id !== 'vertices' && this.tool.id !== 'move') this.setTool('select');
      this.setSelection([ref]);
      if (issue.path && this.tool instanceof SelectTool) this.tool.focusVertex(ref, issue.path);
    }
    if (issue.location && POINT_RULES.has(issue.rule)) {
      this.map.easeTo({ center: [issue.location[0]!, issue.location[1]!], zoom: Math.max(this.map.getZoom(), 19), duration: 400 });
    } else {
      const b = f ? bbox(f.geometry) : null;
      if (b) this.fitBounds(b);
      else if (issue.location) this.map.easeTo({ center: [issue.location[0]!, issue.location[1]!], zoom: Math.max(this.map.getZoom(), 17), duration: 400 });
    }
  }

  getFocusedIssue(): string | null {
    return this.focusedIssue;
  }

  /**
   * Número de errores (no avisos) de una capa: de la validación si la capa está validada entera, o
   * comprobándola ahora sin cambiar la validación en curso. Para avisar antes de exportar.
   */
  async layerErrorCount(layerId: string): Promise<number> {
    const layer = this.store.getLayer(layerId);
    if (!layer) return 0;
    if (this.validator.isFullyValidated(layerId)) return this.validator.list().filter((i) => i.layerId === layerId && i.severity === 'error').length;
    const features = this.store.getFeatures(layerId);
    let n = 0;
    let k = 0;
    for (const f of features) {
      n += checkFeature(layer, f, this.validator.config).filter((i) => i.severity === 'error' && !this.validator.ignored.has(i.id)).length;
      if (++k % 500 === 0) await new Promise((r) => setTimeout(r, 0));
    }
    return n;
  }

  /** Informe de incidencias en CSV o GeoJSON. */
  issueReport(format: 'csv' | 'geojson' = 'csv', opts: { includeIgnored?: boolean } = {}): { data: string; fileName: string; mimeType: string } {
    const rows = this.validator.list({ includeIgnored: opts.includeIgnored ?? true }).map((issue) => {
      const sourceId = this.store.getFeature(issue.layerId, issue.featureId)?.sourceId;
      return { issue, layerName: this.store.getLayer(issue.layerId)?.name ?? issue.layerId, ...(sourceId !== undefined ? { sourceId } : {}) };
    });
    const stamp = new Date().toISOString().slice(0, 10);
    return format === 'csv'
      ? { data: issuesToCsv(rows), fileName: `incidencias-${stamp}.csv`, mimeType: 'text/csv;charset=utf-8' }
      : { data: JSON.stringify(issuesToGeoJson(rows)), fileName: `incidencias-${stamp}.geojson`, mimeType: 'application/geo+json' };
  }

  downloadIssueReport(format: 'csv' | 'geojson' = 'csv'): void {
    const r = this.issueReport(format);
    downloadBlob(new Blob([r.data], { type: r.mimeType }), r.fileName, r.mimeType);
  }

  private emitValidation(): void {
    if (this.focusedIssue && !this.validator.get(this.focusedIssue)) {
      this.focusedIssue = null;
      this.events.emit('issue-focused', { id: null });
    }
    this.renderIssues();
    this.events.emit('validation-changed', this.getValidationSummary());
  }

  /** Marcadores de las incidencias (de capas visibles, sin las ignoradas). */
  private renderIssues(): void {
    if (!this.styleReady) return;
    const visible = new Set(this.store.getLayers().filter((l) => l.visible).map((l) => l.id));
    const features: Feature[] = [];
    for (const i of this.validator.list()) {
      if (!i.location || !visible.has(i.layerId)) continue;
      const props = { id: i.id, severity: i.severity, active: i.id === this.focusedIssue };
      if (i.area && !i.ignored) features.push({ type: 'Feature', geometry: i.area, properties: props });
      features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: i.location }, properties: props });
      if (features.length >= 5000) break;
    }
    this.renderer.setIssues(features);
  }

  private emitEditState(): void {
    const state = this.getEditState();
    this.checkGpsRecording(state.sketchVertices);
    this.events.emit('edit-state-changed', state);
    if (this.gpsRecording) this.renderGps();
  }

  getSelection(): FeatureRef[] {
    return [...this.selection];
  }

  setSelection(refs: FeatureRef[]): void {
    const next = refs.filter((r, i) => this.store.getFeature(r.layerId, r.featureId) && refs.findIndex((x) => sameRef(x, r)) === i);
    const same = next.length === this.selection.length && next.every((r, i) => sameRef(r, this.selection[i]!));
    if (same) return;
    for (const r of this.selection) this.setFeatureState(r, { selected: false });
    this.selection = next;
    this.highlightedPart = null;
    for (const r of next) this.setFeatureState(r, { selected: true });
    if (this.tool instanceof SelectTool) this.tool.focusVertex(null); // el vértice marcado era de la selección anterior
    if (next.length && next.every((r) => r.layerId === next[0]!.layerId)) this.setActiveLayer(next[0]!.layerId);
    this.redraw();
    this.events.emit('selection-changed', { selection: [...next] });
    this.emitEditState();
    this.refreshCommands();
  }

  /** Por qué no se puede seleccionar la red conectada (o `null` si se puede). */
  getSelectConnectedAvailability(): string | null {
    if (!this.selection.length) return tr('core.select.what', { what: tr('core.select.feature') });
    if (this.selection.every((r) => !this.validator.topology?.connectedLayers(r.layerId).length)) return tr('core.select.noTopology');
    return null;
  }

  /**
   * Añade a la selección la red conectada a lo seleccionado: las entidades que comparten un vértice
   * con ella, y así sucesivamente, en las capas que forman nodo (reglas de topología). La búsqueda
   * pasa también por capas ocultas, pero solo se seleccionan las entidades de capas visibles. En
   * 3D, dos vértices con cotas distintas (más que la tolerancia Z del snapping) no están conectados.
   */
  async selectConnected(from?: FeatureRef[], opts: { add?: boolean; replaceWith?: boolean } = {}): Promise<FeatureRef[]> {
    const src = this.validator.topology!;
    if (!from) {
      const reason = this.getSelectConnectedAvailability();
      if (reason) throw new Error(reason);
    }
    const start = (from ?? this.selection).filter((r) => src.connectedLayers(r.layerId).length);
    const found = await this.withBusyIfSlow(tr('core.busy.network'), () =>
      traceNetwork(
        start,
        src,
        (r) => {
          const f = this.store.getFeature(r.layerId, r.featureId);
          return f && f.status !== 'deleted' ? f.geometry : null;
        },
        { tolerance: this.snapper.config.topology.tolerance, zTolerance: this.snapper.config.zTolerance },
      ),
    );
    const visible = found.filter((r) => this.store.getLayer(r.layerId)?.visible);
    if (opts.replaceWith && !opts.add) {
      // Herramienta «Seleccionar red conectada»: la red sustituye a la selección
      this.setSelection(visible);
      this.message('info', tr('core.select.network', { count: visible.length }));
      return visible;
    }
    const add = visible.filter((r) => !this.selection.some((x) => sameRef(x, r)));
    this.setSelection([...this.selection, ...add]);
    this.message('info', add.length ? tr('core.select.connected', { count: add.length }) : tr('core.select.connectedNone'));
    return add;
  }

  /** Por qué no se puede seleccionar todo o invertir la selección de la capa activa (o `null`). */
  getSelectLayerAvailability(): string | null {
    const layer = this.activeLayer ? this.store.getLayer(this.activeLayer) : null;
    if (!layer) return tr('core.select.noLayer');
    if (!layer.visible) return tr('core.select.hiddenLayer');
    return null;
  }

  private activeFeatures(): FeatureRef[] {
    const layerId = this.activeLayer!;
    return this.store
      .getFeatures(layerId)
      .filter((f) => f.status !== 'deleted')
      .map((f) => ({ layerId, featureId: f.id }));
  }

  /** Selecciona todas las entidades de la capa activa. */
  selectAll(): FeatureRef[] {
    const reason = this.getSelectLayerAvailability();
    if (reason) throw new Error(reason);
    const refs = this.activeFeatures();
    this.setSelection(refs);
    return refs;
  }

  /** Selecciona las entidades de la capa activa que no lo están (y quita las demás de la selección). */
  invertSelection(): FeatureRef[] {
    const reason = this.getSelectLayerAvailability();
    if (reason) throw new Error(reason);
    const refs = this.activeFeatures().filter((r) => !this.selection.some((x) => sameRef(x, r)));
    const layerId = this.activeLayer;
    this.setSelection(refs);
    if (layerId) this.setActiveLayer(layerId);
    return refs;
  }

  deleteSelected(): void {
    const refs = this.selection.filter((r) => this.isEditable(r.layerId));
    if (!refs.length) return;
    this.setSelection([]);
    this.store.transact(tr('core.undo.delete', { count: refs.length }), (tx) => {
      for (const r of refs) tx.delete(r.layerId, r.featureId);
    });
  }

  undo(): void {
    this.store.undo();
  }

  redo(): void {
    this.store.redo();
  }

  canUndo(): boolean {
    return this.store.canUndo();
  }

  canRedo(): boolean {
    return this.store.canRedo();
  }

  // =========================================================================================
  // Snapping y mapa base
  // =========================================================================================

  getSnapConfig(): SnapConfig {
    return structuredClone(this.snapper.config);
  }

  setSnapConfig(config: Partial<SnapConfig>): void {
    this.snapper.config = normalizeSnapConfig({ ...this.snapper.config, ...config, topology: { ...this.snapper.config.topology, ...config.topology } });
    this.topoCache.clear();
    if (config.topology && this.validator.ran) {
      this.validator.refreshTopology(this.store);
      this.emitValidation();
    }
    this.events.emit('snap-config-changed', { config: this.getSnapConfig() });
  }

  setSnapping(enabled: boolean): void {
    this.setSnapConfig({ enabled });
  }

  private additiveSelection = false;

  /** Modo «Añadir a la selección»: cada toque añade o quita entidades, como con Mayús (pensado para móvil). */
  isAdditiveSelection(): boolean {
    return this.additiveSelection;
  }

  setAdditiveSelection(on: boolean): void {
    if (this.additiveSelection === on) return;
    this.additiveSelection = on;
    this.events.emit('selection-mode-changed', { additive: on });
  }

  getBasemap(): string {
    return this.basemapId;
  }

  setBasemap(id: string): void {
    if (!this.basemaps.some((b) => b.id === id) || id === this.basemapId) return;
    this.basemapId = id;
    this.styleReady = false;
    this.map.once('style.load', () => {
      this.styleReady = true;
      this.ensureGlyphs();
      this.renderer.ensureAll();
      this.renderer.forgetRasters();
      this.syncRasters();
      this.demManager.styleChanged();
      for (const l of this.store.getLayers()) this.renderer.reload(l.id);
      for (const r of this.selection) this.setFeatureState(r, { selected: true });
      this.renderIssues();
      this.redraw();
      this.view3d.styleChanged();
      this.schedule3D();
    });
    this.map.setStyle(this.styleFor(id), { diff: false });
    this.events.emit('basemap-changed', { id });
  }

  // =========================================================================================
  // Sesión (autoguardado)
  // =========================================================================================

  /** Resumen de la sesión guardada pendiente de recuperar, si la hay. */
  getRecoverableSession(): SessionSummary | null {
    return this.recoverable ? summarize(this.recoverable) : null;
  }

  restoreSession(): Promise<void> {
    const s = this.recoverable;
    this.recoverable = null;
    if (!s || !this.autosaver) return Promise.resolve();
    return this.withBusy(tr('core.busy.restoring'), async () => this.restoreSessionNow(s));
  }

  private restoreSessionNow(s: SavedSession): void {
    const idMap = new Map<string, string>();
    for (const l of s.layers) {
      const id = this.store.hasLayer(l.info.id) ? undefined : l.info.id;
      const info = this.store.addLayer({
        ...(id ? { id } : {}),
        name: l.info.name,
        source: l.info.source,
        fields: l.info.fields,
        style: l.info.style,
        visible: l.info.visible,
        editable: l.info.editable,
        geometryKind: l.info.geometryKind,
        defaultZ: l.info.defaultZ,
        features: l.features.map((f) => ({ geometry: f.geometry, properties: f.properties, status: f.status, internalId: f.id, ...(f.sourceId !== undefined ? { id: f.sourceId } : {}), ...(f.sourceVersion !== undefined ? { version: f.sourceVersion } : {}) })),
      });
      idMap.set(l.info.id, info.id);
    }
    for (const g of s.groups ?? []) {
      const ids = s.layers.filter((l) => l.info.group === g.id).map((l) => idMap.get(l.info.id)!);
      this.store.addGroup(g.name, ids, { id: g.id, collapsed: g.collapsed });
    }
    if (s.history && [...idMap].every(([a, b]) => a === b)) this.store.importHistory(s.history);
    if (s.rasters?.length) {
      this.rasters = s.rasters.map((r) => ({ ...r }));
      this.rastersChanged();
    }
    if (s.dems?.length) void this.restoreDems(s.dems);
    if (s.validation) {
      this.validator.config = normalizeValidationConfig(s.validation.config);
      this.validator.ignored.clear();
      for (const id of s.validation.ignored ?? []) {
        const [rule, layerId, ...rest] = id.split('|');
        this.validator.ignored.add([rule, idMap.get(layerId ?? '') ?? layerId, ...rest].join('|'));
      }
      this.events.emit('validation-config-changed', { config: this.getValidationConfig() });
    }
    this.setActiveLayer(idMap.get(s.activeLayerId ?? '') ?? this.store.getLayers().at(-1)?.id ?? null);
    // Misma ubicación y zoom que al guardar; si la sesión es antigua y no los tiene, encuadrar las capas
    if (isValidView(s.view)) this.map.jumpTo({ center: s.view.center, zoom: s.view.zoom, bearing: s.view.bearing, pitch: s.view.pitch });
    else this.fitLayers([...idMap.values()]);
    this.autosaver!.paused = false;
    void this.autosaver!.flush();
    this.message('info', tr('core.session.restored'));
  }

  async discardSession(): Promise<void> {
    this.recoverable = null;
    if (!this.autosaver) return;
    await this.autosaver.clear();
    // Las fotos guardadas eran de la sesión descartada
    await this.photos().clear().catch(() => undefined);
    await this.demManager.resetStorage();
    this.autosaver.paused = false;
    this.autosaver.schedule();
  }

  /** Borra la sesión guardada (p. ej. tras guardar los cambios en el servidor). */
  async clearSavedSession(): Promise<void> {
    await this.autosaver?.clear();
  }

  // =========================================================================================

  message(level: MessageLevel, text: string): void {
    this.events.emit('message', { level, text });
  }

  on<K extends keyof EditorEvents>(type: K, fn: (payload: EditorEvents[K]) => void): () => void {
    return this.events.on(type, fn);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    void this.autosaver?.flush();
    this.autosaver?.dispose();
    this.stopGps();
    this.tool.deactivate();
    if (this.view3dTimer) clearTimeout(this.view3dTimer);
    this.disposers.forEach((d) => d());
    this.events.removeAllListeners();
    this.store.events.removeAllListeners();
    this.map.remove();
  }

  // =========================================================================================
  // Internos
  // =========================================================================================

  private readonly projector: Projector = {
    project: (c) => {
      const p = this.map.project([c[0]!, c[1]!]);
      return { x: p.x, y: p.y };
    },
    unproject: (p) => this.map.unproject([p.x, p.y]).toArray(),
  };

  private get context(): ToolContext {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const self = this;
    return {
      map: this.map,
      // Las ediciones de las herramientas crean nodos en los cruces (si procede) en la misma transacción
      store: this.nodingStore(),
      plainStore: this.store,
      projector: this.projector,
      activeLayerId: () => self.activeLayer,
      getSelection: () => self.getSelection(),
      setSelection: (r) => self.setSelection(r),
      hitTest: (p, t) => self.hitTest(p, t),
      hitTestBox: (a, b) => self.hitTestBox(a, b),
      hitHandle: (p) => self.hitHandle(p),
      isEditable: (id) => self.isEditable(id),
      drawTarget: (k) => self.drawTarget(k),
      finalizeGeometry: (id, g) => self.finalizeGeometry(id, g),
      preview: (l, f, g) => self.preview(l, f, g),
      refresh: (l) => self.refreshPreview(l),
      redraw: () => self.redraw(),
      deleteSelected: () => self.deleteSelected(),
      setTool: (id) => self.setTool(id),
      message: (lvl, t) => self.message(lvl, t),
      stateChanged: () => self.emitEditState(),
      created: (ref, info) => self.events.emit('feature-drawn', { ...ref, gps: info.gps }),
      applyEdit: (ops) => self.applyEditWith(ops, true),
      identify: (p) => void self.identify(p),
      selectNetwork: async (r, add) => {
        if (!self.validator.topology?.connectedLayers(r.layerId).length) {
          self.message('warning', tr('core.select.noTopology'));
          return;
        }
        await self.selectConnected([r], { add, replaceWith: true });
      },
      sharedVertices: (r, c) => (self.linkShared ? self.sharedVertices(r, c) : []),
      sharedEdges: (r, a, b) => (self.linkShared ? self.sharedEdges(r, a, b) : []),
      isSharedVertex: (r, c) => self.isSharedVertex(r, c),
      zTolerance: () => self.snapper.config.zTolerance,
      segment: (pts, opts) => self.segmentAt(pts, opts),
      segmentAvailability: () => self.getSegmentAvailability(),
    };
  }

  /** Servidor de glifos opcional: estilos cargados por URL sin glifos propios. */
  private ensureGlyphs(): void {
    const url = this.options.glyphs?.trim();
    if (url && !this.map.getStyle()?.glyphs) this.map.setGlyphs(url);
  }

  private styleFor(id: string): StyleSpecification | string {
    const style = this.baseStyleFor(id);
    const url = this.options.glyphs?.trim();
    return typeof style === 'string' || style.glyphs || !url ? style : { ...style, glyphs: url };
  }

  private baseStyleFor(id: string): StyleSpecification | string {
    const def = this.basemaps.find((b) => b.id === id);
    if (!def) return rasterStyle({ id: 'none', name: '', group: '', type: 'raster', layers: [] });
    if (def.type === 'style' && def.style) return def.style;
    return rasterStyle(def);
  }

  private bindStore(): void {
    const s = this.store.events;
    const layersChanged = () => this.events.emit('layers-changed', { layers: this.store.getLayers() });
    s.on('layer-added', ({ layer }) => {
      if (this.styleReady) this.renderer.ensureLayer(layer);
      this.snapper.indexLayer(layer.id, this.store.getFeatures(layer.id));
      layersChanged();
      this.autosaver?.schedule();
    });
    s.on('layer-removed', ({ layerId }) => {
      this.topoCache.clear();
      this.renderer.removeLayer(layerId);
      this.snapper.removeLayer(layerId);
      if (this.validator.removeLayer(layerId) || this.validator.ran) {
        this.validator.refreshTopology(this.store);
        this.emitValidation();
      }
      layersChanged();
      this.autosaver?.schedule();
    });
    s.on('layer-updated', ({ layer }) => {
      this.topoCache.clear();
      if (this.map.getSource(sourceId(layer.id))) this.renderer.applyStyle(layer);
      if (this.validator.needsRefresh(layer)) {
        this.validator.refreshLayer(this.store, layer.id);
        this.emitValidation();
      } else if (this.validator.has(layer.id)) this.renderIssues(); // visibilidad de los marcadores
      this.refreshAvailableTools();
      this.refreshCommands();
      layersChanged();
      this.autosaver?.schedule();
    });
    s.on('layers-reordered', () => {
      this.renderer.applyOrder();
      layersChanged();
      this.autosaver?.schedule();
    });
    s.on('groups-changed', (e) => {
      this.events.emit('layer-groups-changed', e);
      layersChanged();
      this.autosaver?.schedule();
    });
    s.on('features-changed', (e) => {
      if (e.reason === 'load') this.renderer.reload(e.layerId);
      else this.renderer.updateFeatures(e.layerId, e.featureIds);
      this.previewed.delete(e.layerId);
      this.topoCache.clear();
      this.snapper.updateFeatures(
        e.layerId,
        e.featureIds.map((id) => ({ id, feature: this.store.getFeature(e.layerId, id) })),
      );
      if (e.reason === 'undo' || e.reason === 'redo') {
        const alive = this.selection.filter((r) => {
          const f = this.store.getFeature(r.layerId, r.featureId);
          return f && f.status !== 'deleted';
        });
        if (alive.length !== this.selection.length) this.setSelection(alive);
      }
      // Refrescar estados de selección (updateData los conserva, pero un setData completo no siempre)
      for (const r of this.selection) if (r.layerId === e.layerId) this.setFeatureState(r, { selected: true });
      this.redraw();
      if (this.validator.update(this.store, e.layerId, e.featureIds)) this.emitValidation();
      this.refreshCommands();
      this.events.emit('features-changed', e);
      if (e.reason !== 'load') this.autosaver?.schedule();
      else this.events.emit('layers-changed', { layers: this.store.getLayers() });
    });
    s.on('history-changed', (e) => this.events.emit('history-changed', e));
  }

  private bindMap(): void {
    const map = this.map;
    const toEvent = (e: MapMouseEvent | MapTouchEvent): ToolPointerEvent => {
      const oe = e.originalEvent as MouseEvent | TouchEvent;
      const point = { x: e.point.x, y: e.point.y };
      const lngLat = e.lngLat.toArray();
      const touch = this.coarse || (typeof TouchEvent !== 'undefined' && oe instanceof TouchEvent) || Date.now() - this.lastTouchAt < 1000;
      const req = this.picking ? {} : this.tool.snapRequest();
      const snap = req
        ? this.snapper.snap({
            point,
            projector: this.projector,
            editingLayerId: req.editingLayerId ?? this.activeLayer,
            availableLayerIds: this.snapLayerIds(),
            ...(req.excludeVertices ? { excludeVertices: req.excludeVertices } : {}),
            ...(req.excludeFeatures ? { excludeFeatures: req.excludeFeatures } : {}),
            ...(touch ? { toleranceScale: 2 } : {}),
          })
        : null;
      this.guide = null;
      const constrained = this.constrain(point, lngLat, snap, !!oe.shiftKey, touch);
      // La última arista tocada es la referencia de la ortogonalidad y de las guías
      if (snap?.segment && (snap.type === 'edge' || snap.type === 'midpoint')) this.refSegment = { segment: snap.segment, layerId: snap.layerId, featureId: snap.featureId };
      const finalSnap = constrained ? constrained.snap : snap;
      return {
        point,
        lngLat,
        coord: constrained ? constrained.coord : snap ? snap.coord : lngLat,
        snap: finalSnap,
        shiftKey: !!oe.shiftKey,
        addKey: !!oe.shiftKey || this.additiveSelection,
        altKey: !!oe.altKey,
        ctrlKey: !!(oe.ctrlKey || oe.metaKey),
        preventDefault: () => e.preventDefault(),
      };
    };

    const onDown = (e: MapMouseEvent | MapTouchEvent) => {
      if ('button' in e.originalEvent && (e.originalEvent as MouseEvent).button !== 0) return;
      this.pointerDown = true;
      this.map.getCanvas().focus({ preventScroll: true });
      if (this.picking) return; // el mapa se puede mover; el toque se recoge en «click»
      this.tool.onPointerDown?.(toEvent(e));
    };
    const onMove = (e: MapMouseEvent | MapTouchEvent) => {
      const ev = toEvent(e);
      this.lastSnap = ev.snap;
      if (!this.picking) this.tool.onPointerMove?.(ev);
      if (!this.pointerDown) this.updateHover(ev.point);
      this.redraw();
      this.events.emit('pointer-move', { lngLat: ev.coord, snap: ev.snap });
    };
    const onUp = (e: MapMouseEvent | MapTouchEvent) => {
      if (!this.pointerDown) return;
      this.pointerDown = false;
      if (!this.picking) this.tool.onPointerUp?.(toEvent(e));
    };

    map.on('mousedown', onDown);
    map.on('mousemove', onMove);
    map.on('mouseup', onUp);
    map.on('touchstart', (e) => {
      this.lastTouchAt = Date.now();
      if (e.points.length === 1) onDown(e);
    });
    map.on('touchmove', (e) => {
      if (e.points.length === 1) onMove(e);
    });
    map.on('touchend', onUp);
    map.on('click', (e) => {
      const ev = toEvent(e);
      if (this.picking) this.finishPick({ coord: ev.coord, snap: ev.snap ? { layerId: ev.snap.layerId, featureId: ev.snap.featureId, type: ev.snap.type } : null });
      else this.tool.onClick?.(ev);
    });
    map.on('dblclick', (e) => {
      if (!this.picking) this.tool.onDoubleClick?.(toEvent(e));
    });
    map.on('mouseout', () => {
      this.lastSnap = null;
      this.updateHover(null);
      this.redraw();
      this.events.emit('pointer-move', { lngLat: null, snap: null });
    });
    // Arrastres que terminan fuera del canvas
    const winUp = () => {
      if (this.pointerDown) {
        this.pointerDown = false;
        this.tool.onPointerUp?.({ point: { x: 0, y: 0 }, lngLat: [0, 0], coord: [0, 0], snap: null, shiftKey: false, addKey: false, altKey: false, ctrlKey: false, preventDefault: () => {} });
      }
    };
    window.addEventListener('mouseup', winUp);
    this.disposers.push(() => window.removeEventListener('mouseup', winUp));

    if (this.options.keyboard !== false) {
      const container = map.getContainer();
      const onKey = (e: KeyboardEvent) => this.handleKey(e);
      container.addEventListener('keydown', onKey);
      this.disposers.push(() => container.removeEventListener('keydown', onKey));
    }
  }

  /**
   * Espera a que el usuario toque un punto del mapa (con ajuste a vértices y aristas), por ejemplo
   * para que el asistente sepa dónde es «aquí». Mientras tanto la herramienta activa no recibe los
   * toques y la interfaz muestra `prompt` con un botón para cancelar. Devuelve `null` si se cancela
   * (Esc, `cancelPickPoint`, otra petición o `signal`).
   */
  pickPoint(opts: { prompt?: string; signal?: AbortSignal } = {}): Promise<PickedPoint | null> {
    this.finishPick(null);
    if (opts.signal?.aborted) return Promise.resolve(null);
    return new Promise((resolve) => {
      const prompt = opts.prompt?.trim() || tr('core.pick.prompt');
      const onAbort = () => this.picking?.resolve === done && this.finishPick(null);
      const done = (p: PickedPoint | null) => {
        opts.signal?.removeEventListener('abort', onAbort);
        resolve(p);
      };
      this.picking = { prompt, resolve: done };
      opts.signal?.addEventListener('abort', onAbort);
      this.updateCursor();
      this.events.emit('pick-point-changed', { active: true, prompt });
    });
  }

  /**
   * Captura la vista del mapa (fondo, capas de imagen y vectoriales) para el asistente, con una
   * cuadrícula en píxeles: ver `MapCapture`. Pone el mapa en planta si estaba inclinado y espera a
   * que terminen de cargar las teselas (como mucho unos segundos). No funciona en la vista 3D.
   */
  async captureView(opts: { maxSize?: number; grid?: CaptureGrid } = {}): Promise<MapCapture> {
    if (this.is3DView()) throw new Error(tr('core.capture.view3d'));
    if (this.map.getPitch() > 0.1) this.map.jumpTo({ pitch: 0 });
    await waitIdle(this.map);
    return captureMap(this.map, opts);
  }

  // ----- Recorte de objetos de la imagen -----

  private segmenterImpl: Segmenter | null = null;
  /** Análisis de la vista actual (se rehace cuando cambian la vista o las capas de imagen). */
  private segView: { key: string; ready: Promise<{ view: CaptureView; prepared: PreparedImage }> } | null = null;

  /** `null` si se puede recortar de la imagen; si no, el motivo. */
  getSegmentAvailability(): string | null {
    if (this.options.segment?.enabled === false) return tr('core.segment.disabled');
    if (this.is3DView()) return tr('core.segment.view3d');
    return null;
  }

  /** Cambia el modelo de recorte (pruebas, un servicio propio…); `null` vuelve al de la configuración. */
  setSegmenter(segmenter: Segmenter | null): void {
    this.segmenterImpl = segmenter;
    this.segView = null;
  }

  /** Hay alguna capa de imagen (ortofoto, WMS/WMTS, mapa base ráster) visible. */
  hasImageBackground(): boolean {
    return (this.map.getStyle()?.layers ?? []).some((l) => l.type === 'raster' && this.map.getLayoutProperty(l.id, 'visibility') !== 'none');
  }

  /**
   * Recorta el objeto de la imagen de fondo marcado por los puntos (`positive: false`: zona que se
   * quita) con el modelo de recorte, que analiza la vista una vez (la primera vez se descarga) sin las
   * capas vectoriales. Devuelve su contorno simplificado (`tolerance` en metros), escuadrado si se pide
   * y se puede, y con los vértices pegados a los cercanos; falla con el motivo si no hay objeto.
   */
  async segmentAt(points: Array<{ lngLat: Position; positive?: boolean }>, opts: SegmentOptions = {}): Promise<SegmentResult> {
    const why = this.getSegmentAvailability();
    if (why) throw new Error(why);
    if (!points.some((p) => p.positive !== false)) throw new Error(tr('core.segment.noPoint'));
    const { view, prepared } = await this.segmentView();
    const px = points.map((p) => {
      const [x, y] = lngLatToPixel(view, p.lngLat);
      return { x, y, positive: p.positive !== false };
    });
    if (px.some((p) => p.x < 0 || p.y < 0 || p.x > view.width || p.y > view.height)) throw new Error(tr('core.segment.outside'));
    const mask = await prepared.segment(px);
    // La máscara puede venir a otro tamaño que la imagen
    const sx = mask.width / view.width;
    const sy = mask.height / view.height;
    const seed = px.find((p) => p.positive)!;
    const tolPx = opts.tolerance ? opts.tolerance / view.metresPerPixel : 1.2;
    const poly = maskToPolygon(mask, [seed.x * sx, seed.y * sy], { tolerancePx: Math.max(0.5, tolPx * sx) });
    if (!poly) throw new Error(tr('core.segment.nothing'));
    let geometry: Polygon = { type: 'Polygon', coordinates: poly.rings.map((r) => r.map(([x, y]) => pixelToLngLat(view, x / sx, y / sy))) };
    let squared = false;
    if (opts.square) {
      try {
        geometry = orthogonalize(geometry) as Polygon;
        squared = true;
      } catch (err) {
        if (!(err instanceof CadError)) throw err;
      }
    }
    let snapped = 0;
    if (opts.snap !== false) {
      // La tolerancia del ajuste (píxeles de pantalla) en metros; al menos píxel y medio de la imagen
      const screenPx = (view.metresPerPixel * view.width) / (this.map.getCanvas().clientWidth || view.width);
      const tol = Math.max(view.metresPerPixel * 1.5, this.snapper.config.tolerancePx * screenPx);
      geometry = {
        type: 'Polygon',
        coordinates: geometry.coordinates.map((ring) => {
          const r = this.snapToVertices(ring, tol);
          snapped += r.snapped;
          return r.coords;
        }),
      };
    }
    // Cada píxel de la máscara mide (mpp/sx) × (mpp/sy) metros
    const area = (poly.areaPx * view.metresPerPixel ** 2) / (sx * sy);
    return { polygon: geometry, area, touchesEdge: poly.touchesEdge, squared, snapped };
  }

  private segmenter(): Segmenter {
    return (this.segmenterImpl ??= this.options.segment?.segmenter ?? transformersSegmenter(this.options.segment ?? {}));
  }

  /** Identifica la vista: centro, zoom, giro, tamaño y capas de imagen visibles. */
  private segmentViewKey(): string {
    const c = this.map.getCenter();
    const cv = this.map.getCanvas();
    const rasters = (this.map.getStyle()?.layers ?? []).filter((l) => l.type === 'raster' && this.map.getLayoutProperty(l.id, 'visibility') !== 'none').map((l) => l.id);
    return [c.lng.toFixed(9), c.lat.toFixed(9), this.map.getZoom().toFixed(5), this.map.getBearing().toFixed(3), cv.width, cv.height, ...rasters].join('|');
  }

  private async segmentView(): Promise<{ view: CaptureView; prepared: PreparedImage }> {
    if (this.map.getPitch() > 0.1) this.map.jumpTo({ pitch: 0 });
    const key = this.segmentViewKey();
    if (this.segView?.key === key) return this.segView.ready;
    const seg = this.segmenter();
    const ready = (async () => {
      if (seg.load && !seg.loaded?.()) {
        await this.withBusy(tr('core.segment.busy.download'), () => seg.load!()).catch((err) => {
          throw new Error(tr('core.segment.load', { error: err instanceof Error ? err.message : String(err) }));
        });
      }
      return this.withBusy(tr('core.segment.busy.analyse'), async () => {
        await waitIdle(this.map);
        if (!this.hasImageBackground()) this.message('warning', tr('core.segment.noImage'));
        const { rgba, ...view } = await this.captureBackground();
        const prepared = await seg.prepare({ width: view.width, height: view.height, data: rgba });
        return { view, prepared };
      });
    })();
    this.segView = { key, ready };
    ready.catch(() => {
      if (this.segView?.ready === ready) this.segView = null;
    });
    return ready;
  }

  /** Captura la vista sin las capas vectoriales (ni rótulos ni bocetos): solo las imágenes de fondo. */
  private async captureBackground(): Promise<CaptureView & { rgba: Uint8ClampedArray }> {
    const hide = (this.map.getStyle()?.layers ?? [])
      .filter((l) => l.type !== 'raster' && l.type !== 'background' && l.type !== 'hillshade' && this.map.getLayoutProperty(l.id, 'visibility') !== 'none')
      .map((l) => l.id);
    for (const id of hide) this.map.setLayoutProperty(id, 'visibility', 'none');
    try {
      return await captureImage(this.map);
    } finally {
      for (const id of hide) if (this.map.getLayer(id)) this.map.setLayoutProperty(id, 'visibility', 'visible');
    }
  }

  /**
   * Pega cada posición al vértice más cercano de las capas a las que se ajusta (las visibles, si el
   * ajuste es solo a lo visible) a menos de `tolerance` metros; el vértice pegado toma su Z.
   * Devuelve las posiciones y cuántas se han pegado.
   */
  snapToVertices(coords: Position[], tolerance: number): { coords: Position[]; snapped: number } {
    const layers = this.snapLayerIds();
    let snapped = 0;
    const out = coords.map((c) => {
      let best: Position | null = null;
      let bestD = tolerance;
      for (const v of this.snapper.verticesIn(layers, this.metreBox(c, tolerance))) {
        const d = this.metres(c, v.coord);
        if (d <= bestD) {
          bestD = d;
          best = v.coord;
        }
      }
      if (!best) return c;
      snapped++;
      return [...best];
    });
    return { coords: out, snapped };
  }

  /** Cancela la espera de `pickPoint` (que devuelve `null`). */
  cancelPickPoint(): void {
    this.finishPick(null);
  }

  /** Texto de la petición de `pickPoint` en curso, o `null`. */
  getPickPointPrompt(): string | null {
    return this.picking?.prompt ?? null;
  }

  private finishPick(p: PickedPoint | null): void {
    const pick = this.picking;
    if (!pick) return;
    this.picking = null;
    this.updateCursor();
    this.redraw();
    this.events.emit('pick-point-changed', { active: false, prompt: null });
    pick.resolve(p);
  }

  /** Atajos de teclado. Público para que una interfaz externa pueda reenviar teclas. */
  handleKey(e: KeyboardEvent): void {
    const t = (e.composedPath?.()[0] ?? e.target) as HTMLElement | null;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(t.tagName ?? ''))) {
      // En botones solo se ignoran las teclas que el propio botón usa
      if (t.tagName !== 'BUTTON' || e.key === 'Enter' || e.key === ' ') return;
    }
    if (this.picking && e.key === 'Escape') {
      e.preventDefault();
      this.finishPick(null);
      return;
    }
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) this.redo();
      else this.undo();
      return;
    }
    if (mod && e.key.toLowerCase() === 'c' && this.selection.length) {
      e.preventDefault();
      this.copySelection();
      return;
    }
    if (mod && e.key.toLowerCase() === 'v' && this.clipboard) {
      e.preventDefault();
      this.requestPaste();
      return;
    }
    if (mod && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      this.redo();
      return;
    }
    if (this.tool.onKeyDown?.(e)) {
      e.preventDefault();
      return;
    }
    if (mod || e.altKey) return;
    const shortcuts: Record<string, ToolId> = { v: 'select', p: 'draw-point', l: 'draw-line', g: 'draw-polygon', m: 'move', e: 'vertices', r: 'measure', i: 'info' };
    const tool = shortcuts[e.key.toLowerCase()];
    if (tool) {
      // «Seleccionar» vuelve a la selección normal (con edición de vértices): sale de «Añadir a la selección»
      if (tool === 'select') this.setAdditiveSelection(false);
      this.setTool(tool);
      e.preventDefault();
    } else if (e.key.toLowerCase() === 's') {
      this.setSnapping(!this.snapper.config.enabled);
      this.message('info', tr(this.snapper.config.enabled ? 'core.snap.on' : 'core.snap.off'));
      e.preventDefault();
    } else if (e.key.toLowerCase() === 't') {
      this.setTopologyEnabled(!this.snapper.config.topology.enabled);
      e.preventDefault();
    }
  }

  private redrawQueued = false;

  private redraw(): void {
    if (this.redrawQueued || this.destroyed) return;
    this.redrawQueued = true;
    requestAnimationFrame(() => {
      this.redrawQueued = false;
      if (this.destroyed || !this.map.getSource(OVERLAY_SOURCE)) return;
      const features: Feature[] = this.tool.overlay();
      const part = this.highlightedCoords();
      if (part) features.unshift({ type: 'Feature', geometry: { type: 'LineString', coordinates: part }, properties: { kind: 'part' } });
      if (this.guide && this.tool.numericAnchor?.()) {
        const [from, to] = this.guide;
        // Guía prolongada más allá del punto, para ver la dirección
        const beyond: Position = [to[0]! + (to[0]! - from[0]!) * 0.6, to[1]! + (to[1]! - from[1]!) * 0.6];
        features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: [from, beyond] }, properties: { kind: 'guide' } });
      }
      const s = this.lastSnap;
      if (s && (this.picking || this.tool.snapRequest())) {
        features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: s.coord }, properties: { kind: 'snap', snapType: s.type, zConflict: !!s.zConflict } });
      }
      this.renderer.setOverlay(features);
      this.updateCursor();
    });
  }

  private updateCursor(): void {
    const c = this.picking ? 'crosshair' : this.tool.cursor() || (this.hover && this.tool.id === 'select' ? 'pointer' : '');
    this.map.getCanvas().style.cursor = c;
  }

  private updateHover(point: ScreenPoint | null): void {
    const hit = point && (this.tool.id === 'select' || this.tool.id === 'move') ? (this.hitTest(point, 3)[0] ?? null) : null;
    if (hit && this.hover && sameRef(hit, this.hover)) return;
    if (this.hover) this.setFeatureState(this.hover, { hover: false });
    this.hover = hit;
    if (hit) this.setFeatureState(hit, { hover: true });
  }

  private setFeatureState(r: FeatureRef, state: Record<string, boolean>): void {
    if (!this.map.getSource(sourceId(r.layerId))) return;
    try {
      this.map.setFeatureState({ source: sourceId(r.layerId), id: r.featureId }, state);
    } catch {
      /* la entidad aún no está en el tile */
    }
  }

  private selectableLayerIds(): string[] {
    const visible = this.store.getLayers().filter((l) => l.visible);
    if (this.options.selectionScope === 'active') return visible.filter((l) => l.id === this.activeLayer).map((l) => l.id);
    return visible.map((l) => l.id);
  }

  private snapLayerIds(): string[] {
    const layers = this.store.getLayers();
    if (!this.snapper.config.visibleOnly) return layers.map((l) => l.id);
    const scale = this.getScale();
    return layers.filter((l) => l.visible && inScaleRange(l.style, scale)).map((l) => l.id);
  }

  private get touchScale(): number {
    return this.coarse || Date.now() - this.lastTouchAt < 1000 ? 3 : 1;
  }

  private hitTest(point: ScreenPoint, tol = 4): FeatureRef[] {
    tol *= this.touchScale;
    return this.queryRefs([
      [point.x - tol, point.y - tol],
      [point.x + tol, point.y + tol],
    ]);
  }

  private hitTestBox(a: ScreenPoint, b: ScreenPoint): FeatureRef[] {
    return this.queryRefs([
      [Math.min(a.x, b.x), Math.min(a.y, b.y)],
      [Math.max(a.x, b.x), Math.max(a.y, b.y)],
    ]);
  }

  private queryRefs(box: [[number, number], [number, number]]): FeatureRef[] {
    const layers = this.renderer.queryLayerIds(this.selectableLayerIds());
    if (!layers.length) return [];
    const out: FeatureRef[] = [];
    for (const f of this.map.queryRenderedFeatures(box, { layers })) {
      const layerId = f.source.replace(/^me-src-/, '');
      const featureId = String(f.properties?.[FID] ?? f.id);
      if (!out.some((r) => r.layerId === layerId && r.featureId === featureId)) out.push({ layerId, featureId });
    }
    return out;
  }

  /**
   * Asa (vértice o punto medio) de la entidad seleccionada bajo el cursor. Se calcula con las
   * coordenadas, no con lo pintado, para no depender de que el mapa haya repintado las asas.
   */
  private hitHandle(point: ScreenPoint): { kind: 'vertex' | 'midpoint'; path: number[] } | null {
    if (this.selection.length !== 1) return null;
    const ref = this.selection[0]!;
    const geometry = this.store.getFeature(ref.layerId, ref.featureId)?.geometry;
    if (!geometry) return null;
    const tol = this.touchScale > 1 ? 18 : 7;
    const dist = (c: Position) => {
      const p = this.projector.project(c);
      return Math.hypot(p.x - point.x, p.y - point.y);
    };
    let best: { kind: 'vertex' | 'midpoint'; path: number[]; d: number } | null = null;
    for (const v of getVertices(geometry)) {
      const d = dist(v.coord);
      if (d <= tol && (!best || d < best.d)) best = { kind: 'vertex', path: v.path, d };
    }
    if (best) return { kind: best.kind, path: best.path };
    if (geometry.type === 'Point' || geometry.type === 'MultiPoint') return null;
    for (const s of getSegments(geometry)) {
      const d = dist(lerpCoord(s.a, s.b, 0.5, false));
      if (d <= tol && (!best || d < best.d)) best = { kind: 'midpoint', path: s.insertPath, d };
    }
    return best ? { kind: best.kind, path: best.path } : null;
  }

  private isEditable(layerId: string): boolean {
    const l = this.store.getLayer(layerId);
    return !!l && l.editable && l.visible;
  }

  /** Capa donde se dibuja: siempre la activa (la herramienta solo está disponible si es del tipo adecuado). */
  private drawTarget(kind: Exclude<GeometryKind, 'Mixed'>): string | null {
    const id = (Object.keys(DRAW_KIND) as ToolId[]).find((t) => DRAW_KIND[t] === kind);
    if (!id || !this.isToolAvailable(id)) return null;
    return this.activeLayer;
  }

  /**
   * Hace coherente la Z de una geometría con su capa antes de guardarla: completa la que falte en
   * capas 3D, convierte en 3D una capa nueva si se enganchó a algo con cota, y descarta la Z en
   * capas 2D de fichero. Así el snap posterior siempre encuentra Z en todos los vértices.
   */
  private finalizeGeometry(layerId: string, geometry: Geometry): Geometry {
    const layer = this.store.getLayer(layerId);
    if (!layer) return geometry;
    const r = resolveGeometryZ(geometry, { hasZ: layer.source.hasZ, memory: layer.source.format === 'memory', defaultZ: layer.defaultZ });
    if (r.promote) {
      this.store.updateLayer(layerId, { source: { ...layer.source, hasZ: true } });
      this.message('info', tr('core.z.promoted', { layer: layer.name }));
    } else if (r.stripped) {
      this.message('info', tr('core.z.stripped', { layer: layer.name }));
    }
    return r.geometry;
  }

  private preview(layerId: string, featureId: string, geometry: Geometry | null): void {
    const f = this.store.getFeature(layerId, featureId);
    if (!f) return;
    const src = this.map.getSource(sourceId(layerId)) as maplibregl.GeoJSONSource | undefined;
    if (!src) return;
    this.previewed.add(layerId);
    void src.updateData({ add: [toRenderFeature({ ...f, geometry })] }).catch(() => undefined);
  }

  private refreshPreview(layerId: string): void {
    if (!this.previewed.has(layerId)) return;
    this.previewed.delete(layerId);
    this.renderer.reload(layerId);
  }

  /** Encuadra el conjunto de capas indicado. */
  private fitLayers(ids: string[]): void {
    const b = ids
      .map((id) => this.layerBounds(id))
      .reduce<[number, number, number, number] | null>((acc, x) => (!x ? acc : !acc ? x : [Math.min(acc[0], x[0]), Math.min(acc[1], x[1]), Math.max(acc[2], x[2]), Math.max(acc[3], x[3])]), null);
    if (b) this.fitBounds(b);
  }

  /** Vista actual del mapa (ubicación, zoom y orientación). */
  currentView(): SavedView {
    const c = this.map.getCenter();
    return { center: [c.lng, c.lat], zoom: this.map.getZoom(), bearing: this.map.getBearing(), pitch: this.map.getPitch() };
  }

  /** Guarda ahora mismo la sesión y la vista (p. ej. antes de navegar). */
  async flushSession(): Promise<void> {
    await this.autosaver?.flushAll();
  }

  private layerBounds(id: string): [number, number, number, number] | null {
    let b: [number, number, number, number] | null = null;
    for (const f of this.store.getFeatures(id)) {
      const e = bbox(f.geometry);
      if (!e) continue;
      b = b ? [Math.min(b[0], e[0]), Math.min(b[1], e[1]), Math.max(b[2], e[2]), Math.max(b[3], e[3])] : e;
    }
    return b;
  }

  private fitBounds(b: [number, number, number, number], maxZoom = 18): void {
    if (b[0] === b[2] && b[1] === b[3]) this.map.easeTo({ center: [b[0], b[1]], zoom: Math.max(this.map.getZoom(), 16) });
    else this.map.fitBounds(b, { padding: 60, maxZoom, duration: 600 });
  }

  private async initAutosave(): Promise<void> {
    const opts = this.options.autosave;
    if (opts === false) return;
    const storage = opts?.storage ?? (typeof indexedDB !== 'undefined' ? new IndexedDbSessionStorage() : null);
    if (!storage) return;
    const key = opts?.key ?? 'default';
    const historyEntries = opts?.historyEntries ?? 50;
    this.autosaver = new Autosaver(
      storage,
      key,
      opts?.debounceMs ?? 1500,
      () => ({
        version: 1,
        savedAt: Date.now(),
        activeLayerId: this.activeLayer,
        view: this.currentView(),
        layers: this.store.getLayers().map((info) => ({ info, features: this.store.getFeatures(info.id, { includeDeleted: true }).map((f) => structuredClone(f)) })),
        ...(this.rasters.length ? { rasters: this.getRasterLayers() } : {}),
        ...(this.demManager.list().length ? { dems: this.getDems() } : {}),
        ...(this.store.getGroups().length ? { groups: this.store.getGroups() } : {}),
        ...(historyEntries > 0 ? { history: this.store.exportHistory(historyEntries) } : {}),
        validation: { config: this.getValidationConfig(), ignored: [...this.validator.ignored] },
      }),
      (savedAt) => this.events.emit('autosaved', { savedAt }),
      (err) => this.message('error', tr('core.session.saveFailed', { error: err instanceof Error ? err.message : String(err) })),
      () => (this.store.getLayers().length ? this.currentView() : null),
    );
    // Recordar la vista al mover el mapa (guardado ligero, aparte de la sesión)
    const onMoveEnd = () => this.autosaver?.scheduleView();
    this.map.on('moveend', onMoveEnd);
    this.disposers.push(() => this.map.off('moveend', onMoveEnd));
    // Guardar inmediatamente al cerrar o al ocultar la pestaña
    const flush = () => void this.autosaver?.flushAll();
    const onVisibility = () => document.visibilityState === 'hidden' && flush();
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVisibility);
    this.disposers.push(() => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVisibility);
    });
    const saved = await this.autosaver.load();
    if (saved && (saved.layers.length || saved.rasters?.length || saved.dems?.length)) {
      const view = await this.autosaver.loadView(saved);
      if (view) saved.view = view;
      this.recoverable = saved;
      this.autosaver.paused = true;
      this.events.emit('session-recoverable', summarize(saved));
    }
  }
}

export const isBasemapLayer = (id: string) => id.startsWith(BASEMAP_PREFIX);
