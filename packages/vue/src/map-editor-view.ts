import { defineComponent, h, onBeforeUnmount, onMounted, ref, shallowRef, watch, type PropType } from 'vue';
import '@map-editor/web-component';
import type { BasemapDef, EditorEvents, FeatureRef, LayerInfo, LayerOrderMode, MapEditor, MapEditorElement, SearchProvider, SnapConfig, ValidationConfig } from '@map-editor/web-component';

/**
 * Editor vectorial en Vue 3. Crea el Web Component `<map-editor>` ya configurado (el worker de
 * MapLibre y el autoguardado deben conocerse antes de crear el mapa) y expone el editor, las capas
 * y la selección.
 *
 * ```vue
 * <MapEditorView storage-key="obras" @ready="onReady" @selection-change="sel = $event" style="height: 100vh" />
 * ```
 *
 * Las propiedades `center`, `zoom`, `storageKey`, `autosave`, `basemaps` y las URL solo se leen al
 * crear el editor; el resto se puede cambiar en caliente.
 */
export const MapEditorView = defineComponent({
  name: 'MapEditorView',
  props: {
    /** Mapa base (`osm`, `ign-base`, `pnoa`…). */
    basemap: String,
    /** Centro inicial `[lon, lat]`. */
    center: Array as unknown as PropType<[number, number]>,
    zoom: Number,
    /** Clave del autoguardado: una por pantalla o proyecto. */
    storageKey: { type: String, default: 'default' },
    autosave: { type: Boolean, default: true },
    /** Partes de la interfaz: `toolbar layers attributes table basemaps status search view3d gps scale`. */
    ui: { type: String, default: 'toolbar layers attributes table basemaps status search view3d gps scale' },
    snapping: Object as PropType<Partial<SnapConfig>>,
    /** Tolerancias XY/Z y reglas de la validación de geometrías. */
    validation: Object as PropType<Partial<ValidationConfig>>,
    basemaps: Array as PropType<BasemapDef[]>,
    theme: String as PropType<'light' | 'dark'>,
    /** Idioma de la interfaz (`es`, `en`…); sin valor, el del navegador. */
    lang: String,
    /** URL del worker de MapLibre (con un bundler, `maplibre-gl/dist/maplibre-gl-worker.mjs?url`). */
    workerUrl: String,
    sqlWasmUrl: String,
    gdalPath: String,
    osmTileUrl: String,
    glyphs: String,
    wmsProxy: String,
    wmsProxyMode: String as PropType<'auto' | 'always' | 'never'>,
    catalogUrl: String,
    layerOrder: String as PropType<LayerOrderMode>,
    searchSources: Array as PropType<SearchProvider[]>,
    terrainUrl: String,
    terrainEncoding: String as PropType<'terrarium' | 'mapbox'>,
  },
  emits: {
    ready: (_editor: MapEditor) => true,
    'features-change': (_e: EditorEvents['features-changed']) => true,
    'selection-change': (_selection: FeatureRef[]) => true,
    'layers-change': (_layers: LayerInfo[]) => true,
    message: (_e: EditorEvents['message']) => true,
  },
  setup(props, { emit, expose }) {
    const host = ref<HTMLDivElement | null>(null);
    const element = shallowRef<MapEditorElement | null>(null);
    /** El editor (null hasta que esté listo). */
    const editor = shallowRef<MapEditor | null>(null);
    const layers = shallowRef<LayerInfo[]>([]);
    const selection = shallowRef<FeatureRef[]>([]);
    const off: Array<() => void> = [];

    onMounted(() => {
      const e = document.createElement('map-editor');
      e.style.position = 'absolute';
      e.style.inset = '0';
      e.basemap = props.basemap ?? 'osm';
      e.center = props.center?.join(',') ?? '';
      e.zoom = props.zoom ?? Number.NaN;
      e.storageKey = props.storageKey;
      e.noAutosave = !props.autosave;
      e.ui = props.ui;
      e.osmTileUrl = props.osmTileUrl ?? '';
      e.glyphs = props.glyphs ?? '';
      e.sqlWasmUrl = props.sqlWasmUrl ?? '';
      e.gdalPath = props.gdalPath ?? '';
      e.workerUrl = props.workerUrl ?? '';
      e.wmsProxy = props.wmsProxy ?? '';
      e.wmsProxyMode = props.wmsProxyMode ?? 'auto';
      e.layerOrder = props.layerOrder ?? 'geometry';
      e.searchSources = (props.searchSources ?? []).join(' ');
      e.terrainUrl = props.terrainUrl ?? '';
      e.terrainEncoding = props.terrainEncoding ?? '';
      if (props.catalogUrl) e.catalogUrl = props.catalogUrl;
      if (props.snapping) e.snapping = { ...props.snapping };
      if (props.validation) e.validation = { ...props.validation };
      if (props.basemaps) e.basemaps = [...props.basemaps];
      if (props.theme) e.setAttribute('theme', props.theme);
      if (props.lang) e.lang = props.lang;

      const on = <T>(name: string, fn: (detail: T) => void) => {
        const handler = (ev: Event) => fn((ev as CustomEvent<T>).detail);
        e.addEventListener(name, handler);
        off.push(() => e.removeEventListener(name, handler));
      };
      on<{ editor: MapEditor }>('editor-ready', (d) => {
        editor.value = d.editor;
        layers.value = d.editor.getLayers();
        emit('ready', d.editor);
      });
      on<EditorEvents['features-changed']>('editor-change', (d) => emit('features-change', d));
      on<{ selection: FeatureRef[] }>('selection-change', (d) => {
        selection.value = d.selection;
        emit('selection-change', d.selection);
      });
      on<{ layers: LayerInfo[] }>('layers-change', (d) => {
        layers.value = d.layers;
        emit('layers-change', d.layers);
      });
      on<EditorEvents['message']>('editor-message', (d) => emit('message', d));
      host.value!.appendChild(e);
      element.value = e;
    });

    onBeforeUnmount(() => {
      off.forEach((f) => f());
      off.length = 0;
      element.value?.remove();
      element.value = null;
      editor.value = null;
    });

    // Propiedades que pueden cambiar en caliente
    watch(() => props.basemap, (v) => void (element.value && v && (element.value.basemap = v)));
    watch(() => props.ui, (v) => void (element.value && (element.value.ui = v)));
    watch(() => props.layerOrder, (v) => void (element.value && v && (element.value.layerOrder = v)));
    watch(() => props.searchSources?.join(' '), (v) => void (element.value && v !== undefined && (element.value.searchSources = v)));
    watch(() => props.lang, (v) => void (element.value && (element.value.lang = v ?? '')));
    watch(
      () => props.theme,
      (v) => {
        if (!element.value) return;
        if (v) element.value.setAttribute('theme', v);
        else element.value.removeAttribute('theme');
      },
    );
    watch(() => props.snapping, (v) => void (element.value && v && (element.value.snapping = { ...v })), { deep: true });
    watch(() => props.validation, (v) => void (element.value && v && (element.value.validation = { ...v })), { deep: true });

    /** Carga ficheros (como soltarlos sobre el mapa). */
    const loadFiles = async (files: File[]) => {
      await element.value?.loadFiles(files);
    };
    expose({ element, editor, layers, selection, loadFiles });
    return () => h('div', { ref: host, style: { position: 'relative', minHeight: '320px' }, 'data-map-editor-view': '' });
  },
});

/** Lo que expone `<MapEditorView>` por su `ref` (los `ref` de Vue ya desenvueltos). */
export interface MapEditorViewExposed {
  readonly element: MapEditorElement | null;
  readonly editor: MapEditor | null;
  readonly layers: LayerInfo[];
  readonly selection: FeatureRef[];
  loadFiles(files: File[]): Promise<void>;
}
