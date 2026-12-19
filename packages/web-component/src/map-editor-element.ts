import { css, html, LitElement, nothing, unsafeCSS, type PropertyValues } from 'lit';
import maplibreCss from 'maplibre-gl/dist/maplibre-gl.css?inline';
import {
  detectLocale,
  i18nEvents,
  installDropZone,
  MapEditor,
  setLocale,
  type BasemapDef,
  type SegmentConfig,
  type MapEditorOptions,
  getLocale,
  type MessageLevel,
  type SessionSummary,
  type SnapConfig,
  type ValidationConfig,
  type PastePlan,
  type LayerOrderMode,
  SEARCH_PROVIDERS,
  type SearchProvider,
  DEFAULT_TERRAIN_URL,
  type View3DSettings,
  type PhotoSettings,
} from '@map-editor/core';
import type { FeatureInfoState } from './components/feature-info.js';
import { DEFAULT_CATALOG_URL, type OpenServiceDetail } from './components/catalog.js';
import type { CadDialogKind } from './components/cad.js';
import { DictationController } from './components/dictation.js';
import { icons } from './icons.js';
import { controls, theme } from './styles.js';
import { t } from './i18n/index.js';

interface Toast {
  id: number;
  level: MessageLevel;
  text: string;
}

/** Tiempo mínimo que se muestra el aviso de ocupado (ms). */
const MIN_BUSY_MS = 450;

const ALL_UI = ['toolbar', 'layers', 'attributes', 'table', 'basemaps', 'status', 'search', 'view3d', 'gps', 'scale', 'assistant'] as const;
type UiPart = (typeof ALL_UI)[number];

/**
 * `<map-editor>`: editor vectorial completo listo para usar en cualquier aplicación.
 *
 * Atributos: `basemap`, `center` ("lon,lat"), `zoom`, `storage-key`, `no-autosave`,
 * `osm-tile-url`, `glyphs` (servidor de glifos opcional para las etiquetas; sin él se usan las fuentes del dispositivo), `sql-wasm-url`, `gdal-path`, `worker-url` (worker de MapLibre), `wms-proxy` y
 * `wms-proxy-mode` (proxy CORS para WMS), `layer-order` (`geometry` | `load`), `search-sources` (servicios del
 * buscador: `cartociudad`, `ngbe`, `nominatim`), `terrain-url` y `terrain-encoding` (relieve de la vista 3D), `ui` (partes visibles),
 * `theme` (light|dark), `lang` (idioma de la interfaz: `es`, `en`…; por defecto, el del navegador).
 * Propiedades: `snapping` (SnapConfig parcial), `validation` (ValidationConfig parcial), `basemaps` (BasemapDef[]), `segment` (SegmentConfig), `editor` (solo lectura).
 * Eventos: `editor-ready`, `editor-change`, `selection-change`, `layers-change`, `editor-message`.
 */
export class MapEditorElement extends LitElement {
  static override properties = {
    basemap: { type: String },
    center: { type: String },
    zoom: { type: Number },
    storageKey: { type: String, attribute: 'storage-key' },
    noAutosave: { type: Boolean, attribute: 'no-autosave' },
    osmTileUrl: { type: String, attribute: 'osm-tile-url' },
    glyphs: { type: String },
    sqlWasmUrl: { type: String, attribute: 'sql-wasm-url' },
    gdalPath: { type: String, attribute: 'gdal-path' },
    workerUrl: { type: String, attribute: 'worker-url' },
    wmsProxy: { type: String, attribute: 'wms-proxy' },
    wmsProxyMode: { type: String, attribute: 'wms-proxy-mode' },
    catalogUrl: { type: String, attribute: 'catalog-url' },
    layerOrder: { type: String, attribute: 'layer-order' },
    searchSources: { type: String, attribute: 'search-sources' },
    terrainUrl: { type: String, attribute: 'terrain-url' },
    terrainEncoding: { type: String, attribute: 'terrain-encoding' },
    ui: { type: String },
    lang: { type: String, reflect: true },
    snapping: { attribute: false },
    validation: { attribute: false },
    basemaps: { attribute: false },
    segment: { attribute: false },
    toasts: { state: true },
    dragging: { state: true },
    dialog: { state: true },
    tableOpen: { state: true },
    panelOpen: { state: true },
    narrow: { state: true },
    attrDismissed: { state: true },
    attrExpanded: { state: true },
    quickAttrs: { state: true },
    recoverable: { state: true },
    issuesOpen: { state: true },
    geometryOpen: { state: true },
    selectionOpen: { state: true },
    searchOpen: { state: true },
    assistantOpen: { state: true },
    pickPrompt: { state: true },
    assistantBusy: { state: true },
    assistantUnread: { state: true },
    issuesCollapsed: { state: true },
    busyLabel: { state: true },
    featureInfo: { state: true },
  };

  declare basemap: string;
  declare center: string;
  declare zoom: number;
  declare storageKey: string;
  declare noAutosave: boolean;
  declare osmTileUrl: string;
  /** Servidor de glifos de las etiquetas (vacío = el de MapLibre; `none` = sin etiquetas). */
  declare glyphs: string;
  declare sqlWasmUrl: string;
  declare gdalPath: string;
  declare workerUrl: string;
  /** Proxy CORS para servicios WMS (ver `proxy/`). */
  declare wmsProxy: string;
  /** `auto` (por defecto), `always` o `never`. */
  declare wmsProxyMode: 'auto' | 'always' | 'never';
  /** URL del catálogo de servicios (por defecto, el publicado en el repositorio). */
  declare catalogUrl: string;
  /** Dónde se colocan las capas cargadas: `geometry` (polígonos abajo, puntos arriba; por defecto) o `load` (orden de carga). */
  declare layerOrder: LayerOrderMode;
  /** Servicios del buscador separados por comas o espacios (por defecto `cartociudad ngbe nominatim`). */
  declare searchSources: string;
  /** Teselas de elevación de la vista 3D (plantilla `{z}/{x}/{y}`; por defecto, las de AWS Terrain Tiles). */
  declare terrainUrl: string;
  /** Codificación de esas teselas: `terrarium` (por defecto) o `mapbox`. */
  declare terrainEncoding: '' | 'terrarium' | 'mapbox';
  /** Partes visibles de la interfaz, separadas por espacios (`toolbar layers attributes table basemaps status search view3d gps scale assistant`); sin valor, todas. */
  declare ui: string;
  /** Idioma de la interfaz (`es`, `en`…). Sin valor, el del navegador (o inglés si no hay traducción). */
  declare lang: string;
  declare snapping: Partial<SnapConfig> | undefined;
  /** Tolerancias XY/Z y reglas de la validación de geometrías. */
  declare validation: Partial<ValidationConfig> | undefined;
  declare basemaps: BasemapDef[] | undefined;
  /** Recorte de objetos de la imagen (`SegmentConfig`: desactivarlo, otro modelo o un recortador propio). */
  declare segment: SegmentConfig | undefined;
  declare toasts: Toast[];
  declare dragging: boolean;
  declare dialog: { kind: 'export'; layerId: string; groupId?: string } | { kind: 'snap' } | { kind: 'validation' } | { kind: 'paste'; plan: PastePlan } | { kind: 'offset' | 'buffer' } | { kind: 'centerline' } | { kind: CadDialogKind } | { kind: 'wms' | 'wmts'; url?: string; layer?: string } | { kind: 'catalog' } | { kind: 'ogc'; url?: string } | { kind: 'postgis' } | { kind: 'processing' } | null;
  /** Panel de validación abierto (ocupa la zona inferior). */
  declare issuesOpen: boolean;
  /** Panel de validación plegado (móvil): solo la cabecera. */
  declare issuesCollapsed: boolean;
  /** Menú «Geometría» abierto. */
  declare geometryOpen: boolean;
  /** Menú de selección abierto (flecha junto a «Seleccionar»). */
  declare selectionOpen: boolean;
  /** Buscador de lugares abierto. */
  declare searchOpen: boolean;
  /** Asistente IA abierto (la conversación se conserva al cerrarlo). */
  declare assistantOpen: boolean;
  /** Texto mientras se espera a que el usuario toque un punto (`pickPoint`, p. ej. para el asistente). */
  declare pickPrompt: string | null;
  /** Asistente plegado (móvil): solo su cabecera. */
  /** El asistente trabaja (su botón late con el panel cerrado). */
  declare assistantBusy: boolean;
  /** Ha terminado con el panel cerrado: aviso en el botón hasta abrirlo. */
  declare assistantUnread: boolean;
  declare tableOpen: boolean;
  declare panelOpen: boolean;
  /** Pantalla estrecha (móvil): los paneles se muestran como hoja inferior. */
  declare narrow: boolean;
  /** El usuario ha cerrado la hoja de atributos de la selección actual (móvil). */
  declare attrDismissed: boolean;
  /** Hoja de atributos desplegada (móvil): por defecto solo se ve su cabecera. */
  declare attrExpanded: boolean;
  /** Formulario de atributos abierto tras crear una entidad con el GPS (también con la herramienta de dibujo activa). */
  declare quickAttrs: boolean;
  private mq: MediaQueryList | null = null;
  private onMq = (e: MediaQueryListEvent) => (this.narrow = e.matches);
  declare recoverable: SessionSummary | null;
  declare busyLabel: string | null;
  /** Resultado de la última consulta de información (GetFeatureInfo). */
  declare featureInfo: FeatureInfoState | null;
  private busyShownAt = 0;
  private busyHideTimer: ReturnType<typeof setTimeout> | null = null;

  private static lastActive: MapEditorElement | null = null;
  private _editor: MapEditor | null = null;
  private toastId = 0;
  private cleanup: Array<() => void> = [];
  /** Dictado de atributos por voz (solo con el asistente). */
  private dictation: DictationController | null = null;

  /** Instancia del editor headless (disponible tras `editor-ready`). */
  get editor(): MapEditor | null {
    return this._editor;
  }

  /** Promesa que se resuelve con el editor cuando está listo. */
  readonly whenReady: Promise<MapEditor>;
  private resolveReady!: (e: MapEditor) => void;

  static override styles = [
    unsafeCSS(maplibreCss),
    theme,
    controls,
    css`
      :host {
        display: block;
        position: relative;
        outline: none;
        width: 100%;
        height: 100%;
        min-height: 320px;
        overflow: hidden;
      }
      .layout {
        position: absolute;
        inset: 0;
        display: grid;
        grid-template-rows: 1fr auto;
        /* Sin esto la columna se ensancha hasta el contenido (p. ej. una tabla con muchos campos) */
        grid-template-columns: minmax(0, 1fr);
      }
      .stage {
        position: relative;
        min-height: 0;
        min-width: 0;
      }
      #map {
        position: absolute;
        inset: 0;
      }
      .toolbar {
        position: absolute;
        top: 10px;
        left: 10px;
        z-index: 3;
      }
      /* Cada panel tiene su propio scroll: el contenedor no se desplaza */
      .side {
        position: absolute;
        top: 56px;
        right: 54px;
        width: min(340px, calc(100% - 120px));
        max-height: calc(100% - 120px);
        display: flex;
        flex-direction: column;
        gap: 8px;
        z-index: 3;
        overflow: hidden;
        pointer-events: none;
      }
      .side > * {
        pointer-events: auto;
      }
      me-layer-panel {
        flex: 0 1 auto;
        max-height: 55%;
        min-height: min(175px, 55%);
      }
      me-attribute-panel {
        flex: 0 1 auto;
        min-height: 0;
      }
      /* Con los dos paneles, alto fijo: las capas no pasan del 55 % y los atributos tienen siempre el resto */
      .side.both {
        height: calc(100% - 120px);
      }
      /* Sin panel de atributos, el de capas usa todo el alto disponible */
      .side > me-layer-panel:only-child {
        max-height: 100%;
      }
      /* Menú «Geometría»: junto a la barra de herramientas */
      .geo-menu {
        position: absolute;
        top: 10px;
        left: 64px;
        width: min(330px, calc(100% - 140px));
        max-height: calc(100% - 20px);
        overflow: auto;
        /* Por encima de los avisos: el menú lo ha abierto el usuario */
        z-index: 26;
      }
      /* Resultados de la consulta de información: sobre la barra de estado */
      .info-panel {
        position: absolute;
        left: 10px;
        bottom: 60px;
        width: min(380px, calc(100% - 20px));
        max-height: calc(100% - 140px);
        z-index: 5;
      }
      .side-toggle {
        position: absolute;
        top: 10px;
        right: 54px;
        z-index: 3;
      }
      /* Vista 3D y procesos: en columna, bajo los controles de zoom y la brújula */
      .map-buttons {
        position: absolute;
        top: 144px;
        right: 10px;
        z-index: 4;
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        gap: 8px;
      }
      .map-buttons > button {
        width: 40px;
        height: 40px;
        justify-content: center;
        background: var(--me-bg);
      }
      /* Buscador: junto a la barra de herramientas (donde se abre el menú «Geometría», que se cierra al abrirlo) */
      .search {
        position: absolute;
        top: 10px;
        left: 64px;
        z-index: 4;
      }
      .search[open] {
        width: min(380px, calc(100% - 140px));
        max-height: calc(100% - 20px);
        display: flex;
        flex-direction: column;
        /* Por encima de los paneles y avisos: lo ha abierto el usuario */
        z-index: 26;
      }
      /* Asistente IA: el botón junto al buscador; el panel, donde el menú «Geometría» */
      .assistant-toggle {
        position: absolute;
        top: 10px;
        left: 112px;
        z-index: 4;
        width: 40px;
        height: 40px;
        justify-content: center;
        background: var(--me-bg);
      }
      .assistant-toggle .badge {
        position: absolute;
        top: 5px;
        right: 5px;
        width: 9px;
        height: 9px;
        border-radius: 50%;
        background: var(--me-new);
        box-shadow: 0 0 0 2px var(--me-bg);
      }
      .assistant-toggle .badge.busy {
        background: var(--me-primary);
        animation: me-badge 1.4s ease-in-out infinite;
      }
      @keyframes me-badge {
        50% {
          transform: scale(0.6);
          opacity: 0.5;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .assistant-toggle .badge.busy {
          animation-duration: 3.6s;
        }
      }
      .assistant {
        position: absolute;
        top: 10px;
        left: 64px;
        width: min(400px, calc(100% - 140px));
        height: min(600px, calc(100% - 90px));
        /* Por encima de los paneles y avisos: lo ha abierto el usuario */
        z-index: 26;
      }
      .assistant[hidden] {
        display: none;
      }
      /* «Toca el punto»: por encima del asistente, que es quien suele pedirlo */
      .pick {
        position: absolute;
        top: 64px;
        left: 50%;
        transform: translateX(-50%);
        width: min(420px, calc(100% - 140px));
        z-index: 27;
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 8px 8px 8px 12px;
        border: 2px solid var(--me-primary);
      }
      .pick > span {
        flex: 1;
        font-weight: 600;
      }
      .pick > svg {
        flex: none;
        width: 20px;
        height: 20px;
        color: var(--me-primary);
      }
      .bottom-left {
        position: absolute;
        left: 10px;
        right: 190px;
        bottom: 10px;
        z-index: 3;
        display: flex;
        gap: 8px;
        align-items: flex-end;
        pointer-events: none;
      }
      .bottom-left > * {
        pointer-events: auto;
        flex: none;
      }
      .bottom-left me-status-bar {
        flex: 0 1 auto;
        min-width: 0;
      }
      /* Mismo alto que el botón del mapa base, que está al lado */
      .bottom-left > button.panel {
        padding: 6px 10px;
      }
      .table {
        height: min(38vh, 320px);
        border-top: 1px solid var(--me-border);
        background: var(--me-bg);
        display: flex;
        flex-direction: column;
        min-height: 0;
        min-width: 0;
        overflow: hidden;
      }
      .table.issues.collapsed {
        height: auto;
      }
      me-attribute-table,
      me-issues-panel {
        flex: 1;
        min-height: 0;
        min-width: 0;
      }
      .drop {
        position: absolute;
        inset: 0;
        z-index: 30;
        display: grid;
        place-items: center;
        background: color-mix(in srgb, var(--me-primary) 20%, transparent);
        border: 3px dashed var(--me-primary);
        pointer-events: none;
        font-size: 18px;
        font-weight: 600;
        color: var(--me-fg);
      }
      .drop span {
        background: var(--me-bg);
        padding: 12px 20px;
        border-radius: var(--me-radius);
        box-shadow: var(--me-shadow);
      }
      .toasts {
        position: absolute;
        left: 50%;
        transform: translateX(-50%);
        top: 10px;
        z-index: 25;
        display: flex;
        flex-direction: column;
        gap: 6px;
        width: min(520px, calc(100% - 140px));
      }
      .toast {
        padding: 8px 10px 8px 12px;
        display: flex;
        gap: 8px;
        align-items: flex-start;
        border-left: 4px solid var(--me-primary);
      }
      .toast.warning {
        border-left-color: var(--me-modified);
      }
      .toast.error {
        border-left-color: var(--me-deleted);
      }
      .toast span {
        flex: 1;
        padding-top: 3px;
      }
      .banner {
        position: absolute;
        left: 50%;
        transform: translateX(-50%);
        bottom: 46px;
        z-index: 24;
        padding: 10px 12px;
        display: flex;
        gap: 10px;
        align-items: center;
        flex-wrap: wrap;
        width: min(640px, calc(100% - 20px));
      }
      .banner span {
        flex: 1;
        min-width: 200px;
      }
      .actions {
        position: absolute;
        left: 50%;
        transform: translateX(-50%);
        bottom: 52px;
        z-index: 4;
        width: max-content;
        max-width: calc(100% - 20px);
      }
      .busy {
        position: absolute;
        inset: 0;
        z-index: 40;
        display: grid;
        place-items: center;
        background: color-mix(in srgb, var(--me-bg) 35%, transparent);
        pointer-events: auto;
        cursor: progress;
      }
      .busy .card {
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 14px 20px;
        font-size: 15px;
        font-weight: 600;
        max-width: calc(100% - 32px);
      }
      .spinner {
        flex: none;
        width: 22px;
        height: 22px;
        border: 3px solid var(--me-border);
        border-top-color: var(--me-primary);
        border-radius: 50%;
        animation: me-spin 0.8s linear infinite;
      }
      @keyframes me-spin {
        to {
          transform: rotate(360deg);
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .spinner {
          animation-duration: 2.4s;
        }
      }
      .maplibregl-ctrl-bottom-right {
        bottom: 0;
      }
      /* Controles de MapLibre (zoom, brújula, atribución, escala) con los colores del tema */
      .maplibregl-ctrl-group {
        background: var(--me-bg);
      }
      .maplibregl-ctrl-group:not(:empty) {
        box-shadow: var(--me-shadow);
      }
      .maplibregl-ctrl-group button + button {
        border-top-color: var(--me-border);
      }
      .maplibregl-ctrl button .maplibregl-ctrl-icon,
      .maplibregl-ctrl-attrib-button {
        filter: var(--me-ctrl-icon-filter);
      }
      @media (hover: hover) {
        .maplibregl-ctrl button:not(:disabled):hover {
          background-color: var(--me-bg-alt);
        }
      }
      .maplibregl-ctrl.maplibregl-ctrl-attrib {
        background-color: color-mix(in srgb, var(--me-bg) 70%, transparent);
        color: var(--me-fg);
      }
      @media screen {
        .maplibregl-ctrl-attrib.maplibregl-compact {
          background-color: var(--me-bg);
          color: var(--me-fg);
        }
      }
      .maplibregl-ctrl-attrib a {
        color: var(--me-fg);
        opacity: 0.85;
      }
      .maplibregl-ctrl-scale {
        background-color: color-mix(in srgb, var(--me-bg) 75%, transparent);
        border-color: var(--me-fg);
        color: var(--me-fg);
      }
      @media (max-width: 640px) {
        .table {
          height: min(48vh, 380px);
        }
        .bottom-left {
          right: 10px;
        }
        .bottom-left me-status-bar {
          display: none;
        }
        .maplibregl-ctrl-bottom-right .maplibregl-ctrl-scale {
          display: none;
        }
        .actions {
          bottom: calc(64px + var(--me-side-h, 0px));
        }
        .side {
          left: 10px;
          right: 10px;
          top: auto;
          bottom: 56px;
          width: auto;
          max-height: 52%;
          /* Por encima de los botones del mapa: si no, tapan la X de los paneles */
          z-index: 5;
        }
        .side.both {
          height: auto;
        }
        me-layer-panel {
          max-height: 50%;
        }
        .side > me-layer-panel:only-child {
          max-height: 100%;
        }
        /* Debajo de los controles de zoom y la brújula del mapa */
        .side-toggle {
          top: 106px;
          right: 10px;
        }
        .toolbar {
          right: 54px;
        }
        /* Debajo del botón de paneles; abierto, ocupa el ancho bajo la barra (como el menú «Geometría») */
        .search {
          top: 160px;
          left: auto;
          right: 10px;
        }
        .map-buttons {
          top: 212px;
        }
        /* En la columna de botones del mapa, bajo «Procesos» */
        .map-buttons > .assistant-toggle {
          position: relative;
          top: auto;
          left: auto;
        }
        /* Ubicación y escala: abajo a la derecha, justo encima de las atribuciones */
        /* Con un panel abajo (atributos, capas), por encima de él para que el GPS siga a mano */
        .map-buttons.bottom {
          top: auto;
          bottom: calc(44px + var(--me-side-raise, 0px));
        }
        /* Hoja inferior (como los paneles) */
        .assistant {
          top: auto;
          left: 10px;
          right: 10px;
          bottom: 56px;
          width: auto;
          height: 55%;
          z-index: 27;
        }
        .search[open] {
          top: 62px;
          left: 10px;
          width: auto;
          max-height: calc(100% - 140px);
        }
        .info-panel {
          right: 10px;
          width: auto;
          max-height: 50%;
        }
        .geo-menu {
          top: 62px;
          left: 10px;
          right: 10px;
          width: auto;
          max-height: calc(100% - 140px);
        }
        .toasts {
          width: auto;
          left: 10px;
          right: 60px;
          transform: none;
          top: 70px;
          bottom: auto;
        }
        .pick {
          left: 10px;
          right: 58px;
          width: auto;
          transform: none;
        }
      }
    `,
  ];

  constructor() {
    super();
    this.basemap = 'osm';
    this.center = '';
    this.zoom = NaN;
    this.storageKey = 'default';
    this.noAutosave = false;
    this.osmTileUrl = '';
    this.glyphs = '';
    this.sqlWasmUrl = '';
    this.gdalPath = '';
    this.workerUrl = '';
    this.wmsProxy = '';
    this.wmsProxyMode = 'auto';
    this.catalogUrl = '';
    this.layerOrder = 'geometry';
    this.searchSources = '';
    this.terrainUrl = '';
    this.terrainEncoding = '';
    this.searchOpen = false;
    this.assistantOpen = false;
    this.pickPrompt = null;
    this.assistantBusy = false;
    this.assistantUnread = false;
    this.ui = ALL_UI.join(' ');
    this.snapping = undefined;
    this.validation = undefined;
    this.basemaps = undefined;
    this.toasts = [];
    this.dragging = false;
    this.dialog = null;
    this.tableOpen = false;
    // En pantallas pequeñas los paneles empiezan plegados para dejar sitio al mapa
    this.narrow = typeof matchMedia !== 'undefined' && matchMedia('(max-width: 640px)').matches;
    this.panelOpen = !this.narrow;
    this.attrDismissed = false;
    this.attrExpanded = false;
    this.quickAttrs = false;
    this.recoverable = null;
    this.issuesOpen = false;
    this.issuesCollapsed = false;
    this.geometryOpen = false;
    this.selectionOpen = false;
    this.busyLabel = null;
    this.featureInfo = null;
    this.whenReady = new Promise((r) => (this.resolveReady = r));
  }

  private offLocale: (() => void) | null = null;

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('lang')) setLocale(this.lang || detectLocale());
  }

  override connectedCallback(): void {
    super.connectedCallback();
    // Idioma: el del atributo `lang` o el del navegador; repintar si cambia
    setLocale(this.lang || detectLocale());
    this.offLocale ??= i18nEvents.on('locale-changed', () => this.requestUpdate());
    // Enfocable al hacer clic en cualquier zona del componente (atajos de teclado)
    if (!this.hasAttribute('tabindex')) this.tabIndex = -1;
    if (typeof matchMedia !== 'undefined') {
      this.mq = matchMedia('(max-width: 640px)');
      this.narrow = this.mq.matches;
      this.mq.addEventListener('change', this.onMq);
    }
  }

  private has(part: UiPart): boolean {
    return this.ui.split(/[\s,]+/).includes(part);
  }

  protected override firstUpdated(): void {
    const container = this.renderRoot.querySelector<HTMLElement>('#map')!;
    const center = this.center
      .split(',')
      .map(Number)
      .filter((n) => Number.isFinite(n));
    const opts: MapEditorOptions = {
      container,
      basemap: this.basemap,
      ...(this.basemaps ? { basemaps: this.basemaps } : {}),
      ...(this.osmTileUrl ? { osmTileUrl: this.osmTileUrl } : {}),
      ...(this.segment ? { segment: this.segment } : {}),
      ...(this.glyphs ? { glyphs: this.glyphs } : {}),
      ...(center.length === 2 ? { center: center as [number, number] } : {}),
      ...(Number.isFinite(this.zoom) ? { zoom: this.zoom } : {}),
      ...(this.snapping ? { snapping: this.snapping } : {}),
      ...(this.validation ? { validation: this.validation } : {}),
      ...(this.workerUrl ? { workerUrl: this.workerUrl } : {}),
      ...(this.wmsProxy ? { wmsProxy: this.wmsProxy } : {}),
      wmsProxyMode: this.wmsProxyMode,
      layerOrder: this.layerOrder,
      ...(this.searchSources.trim() ? { search: { providers: this.searchProviders() } } : {}),
      view3d: this.terrainOptions(),
      autosave: this.noAutosave ? false : { key: this.storageKey },
      photos: this.savedPhotoSettings(),
      // El teclado se gestiona en el propio componente para que funcione con el foco en cualquier panel
      keyboard: false,
      io: {
        ...(this.sqlWasmUrl ? { sqlWasmUrl: this.sqlWasmUrl } : {}),
        ...(this.gdalPath ? { gdal: { path: this.gdalPath } } : {}),
      },
    };
    const ed = new MapEditor(opts);
    this._editor = ed;
    if (this.has('assistant')) {
      const dictation = new DictationController(ed, { namespace: this.noAutosave ? null : this.storageKey || 'default' });
      this.dictation = dictation;
      this.cleanup.push(() => {
        dictation.dispose();
        this.dictation = null;
      });
    }
    this.cleanup.push(
      ed.on('message', (m) => this.toast(m.level, m.text)),
      ed.on('session-recoverable', (s) => (this.recoverable = s)),
      ed.on('busy-changed', (b) => this.onBusy(b.busy, b.label)),
      ed.on('pick-point-changed', ({ prompt }) => (this.pickPrompt = prompt)),
      ed.on('tool-changed', ({ tool }) => {
        // la herramienta «Vértices» abre su tabla abajo, en lugar de la validación
        if (tool === 'vertices') this.issuesOpen = false;
        this.geometryOpen = false;
        this.selectionOpen = false;
        // al dejar la herramienta «Información» se cierra su panel
        if (tool !== 'info' && this.featureInfo?.lngLat) ed.clearFeatureInfo();
        this.requestUpdate();
      }),
      ed.on('feature-info', (e) => (this.featureInfo = e.lngLat ? e : null)),
      ed.on('validation-changed', () => this.requestUpdate()),
      ed.on('paste-mapping-needed', (plan) => (this.dialog = { kind: 'paste', plan })),
      ed.on('selection-changed', () => {
        this.attrDismissed = false; // una selección nueva vuelve a mostrar los atributos
        this.quickAttrs = false;
        this.requestUpdate();
      }),
      // Entidad tomada con el GPS: se piden sus atributos sin dejar la herramienta de dibujo
      // Resolución y formato de las fotos: se recuerdan en este navegador
      ed.on('photo-settings-changed', (p) => {
        try {
          localStorage.setItem(this.photoSettingsKey(), JSON.stringify(p));
        } catch {
          /* almacenamiento no disponible */
        }
      }),
      ed.on('feature-drawn', (e) => {
        if (!e.gps || !ed.getGpsState().settings.askAttributes || !this.has('attributes')) return;
        this.quickAttrs = true;
        this.attrDismissed = false;
        this.attrExpanded = true;
      }),
      ed.on('features-changed', (e) => this.emit('editor-change', e)),
      ed.on('selection-changed', (e) => this.emit('selection-change', e)),
      ed.on('layers-changed', (e) => this.emit('layers-change', e)),
      ed.on('message', (e) => this.emit('editor-message', e)),
      (() => {
        const onKey = (e: KeyboardEvent) => {
          if (this.dialog) return;
          if (e.key === 'Escape' && (this.geometryOpen || this.selectionOpen)) {
            this.geometryOpen = false;
            this.selectionOpen = false;
            e.preventDefault();
            return;
          }
          // Mientras se dibuja, teclear un número lleva a la distancia del siguiente tramo
          const t = (e.composedPath?.()[0] ?? e.target) as HTMLElement | null;
          const typing = t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName ?? '');
          if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey && /^[0-9]$/.test(e.key) && ed.getEditState().numericInput) {
            const bar = this.renderRoot.querySelector('me-edit-actions') as (HTMLElement & { focusNumeric(v: string): boolean }) | null;
            if (bar?.focusNumeric(e.key)) {
              e.preventDefault();
              return;
            }
          }
          ed.handleKey(e);
        };
        // Si el foco vuelve a <body> (p. ej. el botón pulsado desaparece), los atajos los recibe
        // el último editor con el que se interactuó.
        const onDocKey = (e: KeyboardEvent) => {
          if (MapEditorElement.lastActive === this && (e.target === document.body || e.target === document.documentElement)) onKey(e);
        };
        const onPointer = () => (MapEditorElement.lastActive = this);
        this.addEventListener('keydown', onKey);
        this.addEventListener('pointerdown', onPointer, true);
        document.addEventListener('keydown', onDocKey);
        return () => {
          this.removeEventListener('keydown', onKey);
          this.removeEventListener('pointerdown', onPointer, true);
          document.removeEventListener('keydown', onDocKey);
          if (MapEditorElement.lastActive === this) MapEditorElement.lastActive = null;
        };
      })(),
      installDropZone(this, {
        onFiles: (files) => void this.loadFiles(files),
        onDragStateChange: (a) => (this.dragging = a),
      }),
    );
    void ed.ready.then(() => {
      this.requestUpdate();
      this.resolveReady(ed);
      this.emit('editor-ready', { editor: ed });
    });
    // Tocar el mapa cierra los menús «Geometría» y de selección
    const closeMenu = () => {
      this.geometryOpen = false;
      this.selectionOpen = false;
    };
    container.addEventListener('pointerdown', closeMenu);
    this.cleanup.push(() => container.removeEventListener('pointerdown', closeMenu));
    // Ajustar el mapa cuando cambie el tamaño del contenedor
    const ro = new ResizeObserver(() => ed.map.resize());
    ro.observe(container);
    this.cleanup.push(() => ro.disconnect());
  }

  /** Observa el panel inferior (móvil) para subir la barra de acciones por encima. */
  private sideObserver: ResizeObserver | null = null;
  private observedSide: Element | null = null;

  /** En pantallas estrechas el panel de atributos ocupa la parte de abajo: la barra de acciones va encima. */
  private trackSidePanel(): void {
    const side = this.renderRoot.querySelector('.side');
    if (side === this.observedSide) return;
    this.observedSide = side;
    this.sideObserver ??= new ResizeObserver(() => {
      const h = this.observedSide ? this.observedSide.getBoundingClientRect().height : 0;
      this.style.setProperty('--me-side-h', `${Math.round(h)}px`);
      this.style.setProperty('--me-side-raise', h ? `${Math.round(h) + 20}px` : '0px');
    });
    this.sideObserver.disconnect();
    if (side) this.sideObserver.observe(side);
    else {
      this.style.setProperty('--me-side-h', '0px');
      this.style.setProperty('--me-side-raise', '0px');
    }
  }

  protected override updated(changed: PropertyValues<this>): void {
    this.trackSidePanel();
    const ed = this._editor;
    if (!ed) return;
    if (changed.has('basemap') && changed.get('basemap') !== undefined) ed.setBasemap(this.basemap);
    if (changed.has('snapping') && this.snapping && changed.get('snapping') !== undefined) ed.setSnapConfig(this.snapping);
    if (changed.has('validation') && this.validation && changed.get('validation') !== undefined) void ed.setValidationConfig(this.validation);
    if ((changed.has('wmsProxy') && changed.get('wmsProxy') !== undefined) || (changed.has('wmsProxyMode') && changed.get('wmsProxyMode') !== undefined)) ed.setWmsProxy(this.wmsProxy || null, this.wmsProxyMode);
    if (changed.has('layerOrder') && changed.get('layerOrder') !== undefined) ed.setLayerOrderMode(this.layerOrder);
    if ((changed.has('terrainUrl') && changed.get('terrainUrl') !== undefined) || (changed.has('terrainEncoding') && changed.get('terrainEncoding') !== undefined)) ed.set3DSettings({ terrainUrl: this.terrainUrl || DEFAULT_TERRAIN_URL, terrainEncoding: this.terrainEncoding || 'terrarium' });
    if (changed.has('searchSources') && changed.get('searchSources') !== undefined) ed.setSearchOptions({ providers: this.searchSources.trim() ? this.searchProviders() : [...SEARCH_PROVIDERS] });
    if (changed.has('tableOpen') || changed.has('issuesOpen') || changed.has('issuesCollapsed')) requestAnimationFrame(() => ed.map.resize());
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.sideObserver?.disconnect();
    this.observedSide = null;
    this.offLocale?.();
    this.offLocale = null;
    this.mq?.removeEventListener('change', this.onMq);
    if (this.busyHideTimer) clearTimeout(this.busyHideTimer);
    this.cleanup.forEach((c) => c());
    this.cleanup = [];
    this._editor?.destroy();
    this._editor = null;
  }

  /** Carga ficheros (el indicador de progreso lo gobierna el evento `busy-changed` del editor). */
  async loadFiles(files: File[]): Promise<void> {
    if (!this._editor) return;
    try {
      await this._editor.loadFiles(files);
    } catch (err) {
      this.toast('error', err instanceof Error ? err.message : String(err));
    }
  }

  /** Abre o cierra el asistente IA (ocupa el sitio del menú «Geometría» y del buscador). */
  toggleAssistant(open = !this.assistantOpen): void {
    this.assistantOpen = open;
    if (!open) {
      void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>('.assistant-toggle')?.focus());
      return;
    }
    this.assistantUnread = false;
    this.geometryOpen = this.selectionOpen = this.searchOpen = false;
  }

  /** Abre o cierra el panel de validación (ocupa la zona inferior, en lugar de las tablas). */
  toggleIssues(open = !this.issuesOpen): void {
    this.issuesOpen = open;
    if (!open) return;
    this.issuesCollapsed = false;
    if (this._editor?.getTool() === 'vertices') this._editor.setTool('select');
  }

  /** Muestra el aviso de «ocupado» al menos un instante, para que no parpadee en operaciones rápidas. */
  private onBusy(busy: boolean, label: string | null): void {
    if (this.busyHideTimer) {
      clearTimeout(this.busyHideTimer);
      this.busyHideTimer = null;
    }
    if (busy) {
      this.busyShownAt = Date.now();
      this.busyLabel = label ?? 'Trabajando…';
      return;
    }
    const wait = Math.max(0, MIN_BUSY_MS - (Date.now() - this.busyShownAt));
    this.busyHideTimer = setTimeout(() => (this.busyLabel = null), wait);
  }

  /** Teselas de elevación de los atributos `terrain-url` y `terrain-encoding`. */
  private terrainOptions(): Partial<View3DSettings> {
    return { ...(this.terrainUrl ? { terrainUrl: this.terrainUrl } : {}), ...(this.terrainEncoding ? { terrainEncoding: this.terrainEncoding } : {}) };
  }

  /** Servicios del atributo `search-sources`. */
  private searchProviders(): SearchProvider[] {
    return this.searchSources.split(/[\s,]+/).filter((p): p is SearchProvider => (SEARCH_PROVIDERS as readonly string[]).includes(p));
  }

  override render() {
    const ed = this._editor;
    return html`<div class="layout">
      <div class="stage">
        <div id="map"></div>
        ${ed
          ? html`
              ${this.has('toolbar')
                ? html`<me-toolbar
                    class="toolbar"
                    .editor=${ed}
                    .issuesOpen=${this.issuesOpen}
                    @me-open-snap-settings=${() => (this.dialog = { kind: 'snap' })}
                    @me-toggle-issues-panel=${() => this.toggleIssues()}
                    .geometryOpen=${this.geometryOpen}
                    .selectionOpen=${this.selectionOpen}
                    @me-toggle-geometry-menu=${() => {
                      this.geometryOpen = !this.geometryOpen;
                      // Los menús y el buscador ocupan el mismo sitio
                      if (this.geometryOpen) this.searchOpen = this.selectionOpen = this.assistantOpen = false;
                    }}
                    @me-toggle-selection-menu=${() => {
                      this.selectionOpen = !this.selectionOpen;
                      if (this.selectionOpen) this.searchOpen = this.geometryOpen = this.assistantOpen = false;
                    }}
                  ></me-toolbar>`
                : nothing}
              ${this.geometryOpen && this.has('toolbar')
                ? html`<me-geometry-menu
                    class="geo-menu panel"
                    .editor=${ed}
                    @me-close-geometry-menu=${() => (this.geometryOpen = false)}
                    @me-open-distance-dialog=${(e: CustomEvent<{ kind: 'offset' | 'buffer' | 'centerline' | CadDialogKind }>) => (this.dialog = { kind: e.detail.kind })}
                  ></me-geometry-menu>`
                : nothing}
              ${this.selectionOpen && this.has('toolbar')
                ? html`<me-selection-menu class="geo-menu panel" .editor=${ed} @me-close-selection-menu=${() => (this.selectionOpen = false)}></me-selection-menu>`
                : nothing}
              ${this.renderSide(ed)}
              ${this.has('view3d') || this.has('toolbar') || (this.has('gps') && !this.narrow) || (this.has('assistant') && this.narrow)
                ? html`<div class="map-buttons">
                    ${this.has('view3d') ? html`<me-view3d .editor=${ed}></me-view3d>` : nothing}
                    ${this.has('toolbar')
                      ? html`<button class="panel icon processing" title=${t('process.title')} aria-label=${t('process.title')} aria-haspopup="dialog" @click=${() => (this.dialog = { kind: 'processing' })}>${icons.toolbox}</button>`
                      : nothing}
                    ${this.narrow ? this.renderAssistantToggle() : nothing}
                    ${this.has('gps') && !this.narrow ? html`<me-gps .editor=${ed}></me-gps>` : nothing}
                  </div>`
                : nothing}
              ${this.narrow && (this.has('gps') || this.mobileScale(ed))
                ? html`<div class="map-buttons bottom">
                    ${this.has('gps') ? html`<me-gps .editor=${ed} up></me-gps>` : nothing}
                    ${this.mobileScale(ed) ? html`<me-scale .editor=${ed}></me-scale>` : nothing}
                  </div>`
                : nothing}
              ${this.has('search')
                ? html`<me-search
                    class="search"
                    .editor=${ed}
                    .open=${this.searchOpen}
                    @me-toggle-search=${(e: CustomEvent<{ open: boolean }>) => {
                      this.searchOpen = e.detail.open;
                      if (this.searchOpen) this.geometryOpen = this.selectionOpen = this.assistantOpen = false;
                    }}
                  ></me-search>`
                : nothing}
              ${this.has('assistant')
                ? html`${this.narrow ? nothing : this.renderAssistantToggle()}
                    <me-assistant
                      class="assistant panel"
                      ?hidden=${this.narrow && !!this.pickPrompt}
                      .editor=${ed}
                      .catalogUrl=${this.catalogUrl || DEFAULT_CATALOG_URL}
                      .open=${this.assistantOpen}
                      @me-close-assistant=${() => this.toggleAssistant(false)}
                      @me-assistant-busy=${(e: CustomEvent<{ busy: boolean }>) => {
                        this.assistantBusy = e.detail.busy;
                        if (!e.detail.busy && !this.assistantOpen) this.assistantUnread = true;
                      }}
                    ></me-assistant>`
                : nothing}
              ${this.featureInfo?.lngLat ? html`<me-feature-info class="info-panel panel" .editor=${ed} .info=${this.featureInfo}></me-feature-info>` : nothing}
              <div class="bottom-left">
                ${this.has('basemaps') ? html`<me-basemap-switcher .editor=${ed}></me-basemap-switcher>` : nothing}
                ${this.has('table') && (!this.tableOpen || this.issuesOpen) && ed.getTool() !== 'vertices'
                  ? html`<button class="panel" title=${t('table.title')} @click=${() => ((this.tableOpen = true), (this.issuesOpen = false))}>${icons.table} ${t('table.button')}</button>`
                  : nothing}
                ${!this.narrow && this.has('scale') ? html`<me-scale .editor=${ed} lockable></me-scale>` : nothing}
                ${this.has('status') ? html`<me-status-bar .editor=${ed}></me-status-bar>` : nothing}
              </div>

            `
          : nothing}
        ${ed && this.has('toolbar') && !this.quickFormShown(ed) ? html`<me-edit-actions class="actions" .editor=${ed}></me-edit-actions>` : nothing}
        ${this.pickPrompt
          ? html`<div class="pick panel" role="status" aria-live="polite">
              ${icons.location}<span>${this.pickPrompt}</span>
              <button class="outline" @click=${() => this._editor?.cancelPickPoint()}>${t('common.cancel')}</button>
            </div>`
          : nothing}
        ${this.renderRecovery()} ${this.renderToasts()}
        ${this.busyLabel
          ? html`<div class="busy" role="status" aria-live="polite" aria-busy="true">
              <div class="card panel"><span class="spinner" aria-hidden="true"></span><span>${this.busyLabel}</span></div>
            </div>`
          : nothing}
        ${this.dragging ? html`<div class="drop"><span>${t('drop.hint')}</span></div>` : nothing}
        ${ed && this.dialog?.kind === 'export'
          ? html`<me-export-dialog .editor=${ed} .layerId=${this.dialog.layerId} .groupId=${this.dialog.groupId ?? ''} @me-close-dialog=${() => (this.dialog = null)}></me-export-dialog>`
          : nothing}
        ${ed && this.dialog?.kind === 'snap' ? html`<me-snap-settings .editor=${ed} @me-close-dialog=${() => (this.dialog = null)}></me-snap-settings>` : nothing}
        ${ed && (this.dialog?.kind === 'offset' || this.dialog?.kind === 'buffer')
          ? html`<me-distance-dialog .editor=${ed} .kind=${this.dialog.kind} @me-close-dialog=${() => (this.dialog = null)}></me-distance-dialog>`
          : nothing}
        ${ed && (this.dialog?.kind === 'move-by' || this.dialog?.kind === 'points-along' || this.dialog?.kind === 'simplify' || this.dialog?.kind === 'densify')
          ? html`<me-cad-dialog .editor=${ed} .kind=${this.dialog.kind} @me-close-dialog=${() => (this.dialog = null)}></me-cad-dialog>`
          : nothing}
        ${ed && this.dialog?.kind === 'centerline' ? html`<me-centerline-dialog .editor=${ed} @me-close-dialog=${() => (this.dialog = null)}></me-centerline-dialog>` : nothing}
        ${ed && this.dialog?.kind === 'ogc' ? html`<me-ogc-dialog .editor=${ed} .initialUrl=${this.dialog.url ?? ''} @me-close-dialog=${() => (this.dialog = null)}></me-ogc-dialog>` : nothing}
        ${ed && this.dialog?.kind === 'postgis'
          ? html`<me-postgis-dialog .editor=${ed} @me-close-dialog=${() => (this.dialog = null)} @me-open-ogc=${(e: CustomEvent<{ url: string }>) => (this.dialog = { kind: 'ogc', url: e.detail.url })}></me-postgis-dialog>`
          : nothing}
        ${ed && this.dialog?.kind === 'wms'
          ? html`<me-wms-dialog .editor=${ed} .initialUrl=${this.dialog.url ?? ''} .initialLayer=${this.dialog.layer ?? ''} @me-close-dialog=${() => (this.dialog = null)}></me-wms-dialog>`
          : nothing}
        ${ed && this.dialog?.kind === 'wmts'
          ? html`<me-wmts-dialog .editor=${ed} .initialUrl=${this.dialog.url ?? ''} .initialLayer=${this.dialog.layer ?? ''} @me-close-dialog=${() => (this.dialog = null)}></me-wmts-dialog>`
          : nothing}
        ${ed && this.dialog?.kind === 'catalog'
          ? html`<me-catalog-dialog
              .editor=${ed}
              .catalogUrl=${this.catalogUrl || DEFAULT_CATALOG_URL}
              @me-close-dialog=${() => (this.dialog = null)}
              @me-open-service=${(e: CustomEvent<OpenServiceDetail>) => (this.dialog = { kind: e.detail.kind, url: e.detail.url, ...(e.detail.layer ? { layer: e.detail.layer } : {}) })}
            ></me-catalog-dialog>`
          : nothing}
        ${ed && this.dialog?.kind === 'paste'
          ? html`<me-paste-dialog .editor=${ed} .plan=${this.dialog.plan} @me-close-dialog=${() => (this.dialog = null)}></me-paste-dialog>`
          : nothing}
        ${ed && this.dialog?.kind === 'processing' ? html`<me-processing-dialog .editor=${ed} @me-close-dialog=${() => (this.dialog = null)}></me-processing-dialog>` : nothing}
        ${ed && this.dialog?.kind === 'validation' ? html`<me-validation-settings .editor=${ed} @me-close-dialog=${() => (this.dialog = null)}></me-validation-settings>` : nothing}
      </div>
      ${ed && this.issuesOpen
        ? html`<div class="table issues ${this.narrow && this.issuesCollapsed ? 'collapsed' : ''}">
            <me-issues-panel
              .editor=${ed}
              .collapsible=${this.narrow}
              .collapsed=${this.narrow && this.issuesCollapsed}
              @me-toggle-issues=${() => (this.issuesCollapsed = !this.issuesCollapsed)}
              @me-close-issues=${() => (this.issuesOpen = false)}
              @me-open-validation-settings=${() => (this.dialog = { kind: 'validation' })}
            ></me-issues-panel>
          </div>`
        : ed && ed.getTool() === 'vertices'
        ? html`<div class="table"><me-vertex-table .editor=${ed} @me-close-vertices=${() => ed.setTool('select')}></me-vertex-table></div>`
        : ed && this.tableOpen
          ? html`<div class="table"><me-attribute-table .editor=${ed} @me-close-table=${() => (this.tableOpen = false)}></me-attribute-table></div>`
          : nothing}
    </div>`;
  }

  private photoSettingsKey(): string {
    return `map-editor:${this.storageKey || 'default'}:photo-settings`;
  }

  private savedPhotoSettings(): Partial<PhotoSettings> {
    try {
      const v = JSON.parse(localStorage.getItem(this.photoSettingsKey()) ?? 'null') as Partial<PhotoSettings> | null;
      return v && typeof v === 'object' ? { ...(typeof v.maxSize === 'number' ? { maxSize: v.maxSize } : {}), ...(v.format === 'webp' || v.format === 'jpeg' ? { format: v.format } : {}), ...(typeof v.quality === 'number' ? { quality: v.quality } : {}) } : {};
    } catch {
      return {};
    }
  }

  /** En el móvil, el formulario rápido de atributos (GPS) ocupa el sitio de la barra de acciones. */
  private quickFormShown(ed: MapEditor): boolean {
    return this.narrow && this.quickAttrs && !this.attrDismissed && ed.getSelection().length > 0 && this.has('attributes');
  }

  /**
   * Paneles laterales. En escritorio, capas y atributos van en una columna, cada uno con su scroll.
   * En pantallas estrechas son una hoja inferior: las capas bajo el botón y los atributos aparecen
   * solos al seleccionar una entidad (se pueden cerrar).
   */
  /** En el móvil la escala va bajo los botones de la derecha; con un panel abierto se oculta (lo taparía). */
  /** Botón del asistente: junto al buscador en escritorio; en móvil, en la columna de botones del mapa, bajo «Procesos». */
  private renderAssistantToggle() {
    if (!this.has('assistant') || this.assistantOpen) return nothing;
    return html`<button
      class="panel icon assistant-toggle"
      title=${this.assistantBusy ? t('assistant.working') : this.assistantUnread ? t('assistant.unread') : t('assistant.button')}
      aria-label=${this.assistantBusy ? `${t('assistant.button')}: ${t('assistant.working')}` : this.assistantUnread ? `${t('assistant.button')}: ${t('assistant.unread')}` : t('assistant.button')}
      aria-expanded="false"
      @click=${() => this.toggleAssistant(true)}
    >
      ${icons.assistant}${this.assistantBusy ? html`<span class="badge busy"></span>` : this.assistantUnread ? html`<span class="badge"></span>` : nothing}
    </button>`;
  }

  private mobileScale(ed: MapEditor): boolean {
    return this.narrow && this.has('scale') && !this.panelOpen && !ed.getSelection().length;
  }

  private renderSide(ed: MapEditor) {
    const hasLayers = this.has('layers');
    const hasAttrs = this.has('attributes');
    if (!hasLayers && !hasAttrs) return nothing;
    const tool = ed.getTool();
    const selected = ed.getSelection().length > 0;
    const showLayers = hasLayers && this.panelOpen;
    // El panel de atributos no depende del de capas: aparece con una selección y se cierra con su X
    const showAttrs = hasAttrs && selected && !this.attrDismissed && (!this.narrow || tool === 'select' || tool === 'move' || this.quickAttrs);
    return html`
      <!-- Con el panel de capas abierto se cierra con su X (arriba a la derecha, como el resto de paneles) -->
      ${showLayers
        ? nothing
        : html`<button class="panel side-toggle icon" title=${t(this.panelOpen ? 'panels.hide' : 'panels.show')} aria-label=${t('panels.label')} aria-expanded=${this.panelOpen} @click=${() => (this.panelOpen = !this.panelOpen)}>
            ${this.panelOpen ? icons.close : icons.layers}
          </button>`}
      ${showLayers || showAttrs
        ? html`<div class="side ${showLayers && showAttrs ? 'both' : ''}">
            ${showLayers
              ? html`<me-layer-panel
                  class="panel"
                  .editor=${ed}
                  closable
                  @me-close-layers=${() => {
                    this.panelOpen = false;
                    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>('.side-toggle')?.focus());
                  }}
                  @me-open-export=${(e: CustomEvent<{ layerId?: string; groupId?: string }>) => (this.dialog = { kind: 'export', layerId: e.detail.layerId ?? '', ...(e.detail.groupId ? { groupId: e.detail.groupId } : {}) })}
                  @me-open-wms=${() => (this.dialog = { kind: 'wms' })}
                  @me-open-wmts=${() => (this.dialog = { kind: 'wmts' })}
                  @me-open-ogc=${() => (this.dialog = { kind: 'ogc' })}
                  @me-open-postgis=${() => (this.dialog = { kind: 'postgis' })}
                  @me-open-catalog=${() => (this.dialog = { kind: 'catalog' })}
                ></me-layer-panel>`
              : nothing}
            ${showAttrs ? html`<me-attribute-panel class="panel" .editor=${ed} .dictation=${this.dictation} .dismissible=${true} .collapsible=${this.narrow} .collapsed=${this.narrow && !this.attrExpanded} @me-toggle-attributes=${() => (this.attrExpanded = !this.attrExpanded)} @me-close-attributes=${() => ((this.attrDismissed = true), (this.quickAttrs = false))}></me-attribute-panel>` : nothing}
          </div>`
        : nothing}
    `;
  }

  private renderRecovery() {
    const r = this.recoverable;
    if (!r) return nothing;
    const when = new Date(r.savedAt).toLocaleString(getLocale());
    return html`<div class="banner panel" role="alert">
      ${icons.info}
      <span>${t('recovery.text', { when, layers: t('recovery.layers', { count: r.layerCount }), changes: t('recovery.changes', { count: r.changeCount }) })}</span>
      <button class="primary" @click=${async () => ((this.recoverable = null), await this._editor?.restoreSession())}>${t('recovery.restore')}</button>
      <button
        class="outline"
        @click=${async () => {
          if (r.changeCount && !confirm(t('recovery.discard.confirm'))) return;
          this.recoverable = null;
          await this._editor?.discardSession();
        }}
      >
        ${t('recovery.discard')}
      </button>
    </div>`;
  }

  private renderToasts() {
    if (!this.toasts.length) return nothing;
    return html`<div class="toasts" aria-live="polite">
      ${this.toasts.map(
        (m) => html`<div class="toast panel ${m.level}" role=${m.level === 'error' ? 'alert' : 'status'}>
          <span>${m.text}</span>
          <button class="icon" aria-label=${t('toast.close')} @click=${() => this.dismiss(m.id)}>${icons.close}</button>
        </div>`,
      )}
    </div>`;
  }

  private toast(level: MessageLevel, text: string): void {
    const id = ++this.toastId;
    this.toasts = [...this.toasts.slice(-3), { id, level, text }];
    setTimeout(() => this.dismiss(id), level === 'error' ? 12000 : level === 'warning' ? 8000 : 4000);
  }

  private dismiss(id: number): void {
    this.toasts = this.toasts.filter((t) => t.id !== id);
  }

  private emit(name: string, detail: unknown): void {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }
}
