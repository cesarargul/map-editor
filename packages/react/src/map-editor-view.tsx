import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type CSSProperties } from 'react';
import '@map-editor/web-component';
import type { BasemapDef, EditorEvents, FeatureRef, LayerInfo, LayerOrderMode, MapEditor, MapEditorElement, SearchProvider, SnapConfig, ValidationConfig } from '@map-editor/web-component';

/** Propiedades de `<MapEditorView>`. Las marcadas «al iniciar» solo se leen al crear el editor. */
export interface MapEditorViewProps {
  /** Mapa base (`osm`, `ign-base`, `pnoa`…). */
  basemap?: string;
  /** Centro inicial `[lon, lat]` (al iniciar). */
  center?: [number, number];
  /** Zoom inicial (al iniciar). */
  zoom?: number;
  /** Clave del autoguardado: una por pantalla o proyecto (al iniciar). */
  storageKey?: string;
  /** Autoguardado en el navegador (al iniciar; por defecto, sí). */
  autosave?: boolean;
  /** Partes de la interfaz: `toolbar layers attributes table basemaps status search view3d gps`. */
  ui?: string;
  snapping?: Partial<SnapConfig>;
  /** Tolerancias XY/Z y reglas de la validación de geometrías. */
  validation?: Partial<ValidationConfig>;
  /** Mapas base propios (al iniciar). */
  basemaps?: BasemapDef[];
  theme?: 'light' | 'dark';
  /** Idioma de la interfaz (`es`, `en`…); sin valor, el del navegador. */
  lang?: string;
  /** URL del worker de MapLibre (al iniciar; con un bundler, `maplibre-gl/dist/maplibre-gl-worker.mjs?url`). */
  workerUrl?: string;
  /** URL de `sql-wasm.wasm` para GeoPackage (al iniciar). */
  sqlWasmUrl?: string;
  /** Carpeta de GDAL-WASM para formatos adicionales (al iniciar). */
  gdalPath?: string;
  /** Teselas OSM propias para producción (al iniciar). */
  osmTileUrl?: string;
  /** Servidor de glifos de las etiquetas; `none` las desactiva (al iniciar). */
  glyphs?: string;
  /** Proxy CORS para servicios remotos y cuándo usarlo (al iniciar). */
  wmsProxy?: string;
  wmsProxyMode?: 'auto' | 'always' | 'never';
  /** Catálogo de servicios WMS/WMTS (al iniciar). */
  catalogUrl?: string;
  /** Dónde se colocan las capas cargadas: `geometry` (por defecto) o `load`. */
  layerOrder?: LayerOrderMode;
  /** Servicios del buscador de lugares. */
  searchSources?: SearchProvider[];
  /** Teselas de elevación de la vista 3D y su codificación (al iniciar). */
  terrainUrl?: string;
  terrainEncoding?: 'terrarium' | 'mapbox';
  className?: string;
  style?: CSSProperties;
  /** El editor está listo. */
  onReady?: (editor: MapEditor) => void;
  onFeaturesChange?: (e: EditorEvents['features-changed']) => void;
  onSelectionChange?: (selection: FeatureRef[]) => void;
  onLayersChange?: (layers: LayerInfo[]) => void;
  /** Mensajes del editor (información, avisos y errores). */
  onMessage?: (e: EditorEvents['message']) => void;
}

/** Lo que da la `ref` de `<MapEditorView>`. */
export interface MapEditorViewHandle {
  /** El elemento `<map-editor>`. */
  readonly element: MapEditorElement | null;
  /** El editor (null hasta que esté listo). */
  readonly editor: MapEditor | null;
  /** Carga ficheros (como soltarlos sobre el mapa). */
  loadFiles(files: File[]): Promise<void>;
}

/**
 * Editor vectorial en React. Crea el Web Component `<map-editor>` ya configurado (el worker de
 * MapLibre y el autoguardado deben conocerse antes de crear el mapa).
 *
 * ```tsx
 * <MapEditorView storageKey="obras" onReady={(editor) => setEditor(editor)} style={{ height: '100vh' }} />
 * ```
 */
export const MapEditorView = forwardRef<MapEditorViewHandle, MapEditorViewProps>(function MapEditorView(props, ref) {
  const host = useRef<HTMLDivElement>(null);
  const [el, setEl] = useState<MapEditorElement | null>(null);
  const editor = useRef<MapEditor | null>(null);
  // Las funciones más recientes, sin volver a registrar los eventos
  const cb = useRef(props);
  cb.current = props;

  useEffect(() => {
    const p = cb.current;
    const e = document.createElement('map-editor');
    // Ocupa todo el contenedor
    e.style.position = 'absolute';
    e.style.inset = '0';
    e.basemap = p.basemap ?? 'osm';
    e.center = p.center?.join(',') ?? '';
    e.zoom = p.zoom ?? Number.NaN;
    e.storageKey = p.storageKey ?? 'default';
    e.noAutosave = p.autosave === false;
    e.ui = p.ui ?? 'toolbar layers attributes table basemaps status search view3d gps';
    e.osmTileUrl = p.osmTileUrl ?? '';
    e.glyphs = p.glyphs ?? '';
    e.sqlWasmUrl = p.sqlWasmUrl ?? '';
    e.gdalPath = p.gdalPath ?? '';
    e.workerUrl = p.workerUrl ?? '';
    e.wmsProxy = p.wmsProxy ?? '';
    e.wmsProxyMode = p.wmsProxyMode ?? 'auto';
    e.layerOrder = p.layerOrder ?? 'geometry';
    e.searchSources = (p.searchSources ?? []).join(' ');
    e.terrainUrl = p.terrainUrl ?? '';
    e.terrainEncoding = p.terrainEncoding ?? '';
    if (p.catalogUrl) e.catalogUrl = p.catalogUrl;
    if (p.snapping) e.snapping = p.snapping;
    if (p.validation) e.validation = p.validation;
    if (p.basemaps) e.basemaps = p.basemaps;
    if (p.theme) e.setAttribute('theme', p.theme);
    if (p.lang) e.lang = p.lang;

    const off: Array<() => void> = [];
    const on = <T,>(name: string, fn: (detail: T) => void) => {
      const h = (ev: Event) => fn((ev as CustomEvent<T>).detail);
      e.addEventListener(name, h);
      off.push(() => e.removeEventListener(name, h));
    };
    on<{ editor: MapEditor }>('editor-ready', (d) => {
      editor.current = d.editor;
      cb.current.onReady?.(d.editor);
    });
    on<EditorEvents['features-changed']>('editor-change', (d) => cb.current.onFeaturesChange?.(d));
    on<{ selection: FeatureRef[] }>('selection-change', (d) => cb.current.onSelectionChange?.(d.selection));
    on<{ layers: LayerInfo[] }>('layers-change', (d) => cb.current.onLayersChange?.(d.layers));
    on<EditorEvents['message']>('editor-message', (d) => cb.current.onMessage?.(d));

    host.current!.appendChild(e);
    setEl(e);
    return () => {
      off.forEach((f) => f());
      e.remove();
      editor.current = null;
      setEl(null);
    };
  }, []);

  // Propiedades que pueden cambiar en caliente (los objetos se comparan por contenido)
  const { basemap, ui, layerOrder, lang, theme, snapping, validation } = props;
  const sources = props.searchSources?.join(' ');
  const snapKey = snapping && JSON.stringify(snapping);
  const validationKey = validation && JSON.stringify(validation);
  useEffect(() => void (el && basemap && el.basemap !== basemap && (el.basemap = basemap)), [el, basemap]);
  useEffect(() => void (el && ui !== undefined && (el.ui = ui)), [el, ui]);
  useEffect(() => void (el && layerOrder && (el.layerOrder = layerOrder)), [el, layerOrder]);
  useEffect(() => void (el && sources !== undefined && (el.searchSources = sources)), [el, sources]);
  useEffect(() => void (el && (el.lang = lang ?? '')), [el, lang]);
  useEffect(() => {
    if (!el) return;
    if (theme) el.setAttribute('theme', theme);
    else el.removeAttribute('theme');
  }, [el, theme]);
  useEffect(() => void (el && snapKey && (el.snapping = JSON.parse(snapKey) as Partial<SnapConfig>)), [el, snapKey]);
  useEffect(() => void (el && validationKey && (el.validation = JSON.parse(validationKey) as Partial<ValidationConfig>)), [el, validationKey]);

  useImperativeHandle(
    ref,
    () => ({
      get element() {
        return el;
      },
      get editor() {
        return editor.current;
      },
      loadFiles: async (files: File[]) => {
        await el?.loadFiles(files);
      },
    }),
    [el],
  );

  return <div ref={host} className={props.className} style={{ position: 'relative', minHeight: 320, ...props.style }} data-map-editor-view="" />;
});
