import { createApp, defineComponent, h, nextTick, ref, shallowRef, type App } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';

// El Web Component real necesita WebGL: se sustituye por uno falso que emite los mismos eventos
vi.mock('@map-editor/web-component', () => {
  type Listener = (p: unknown) => void;
  class FakeEditor {
    listeners = new Map<string, Set<Listener>>();
    layers: Array<{ id: string }> = [];
    selection: Array<{ layerId: string; featureId: string }> = [];
    on(type: string, fn: Listener) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type)!.add(fn);
      return () => this.listeners.get(type)!.delete(fn);
    }
    emit(type: string, p: unknown) {
      this.listeners.get(type)?.forEach((f) => f(p));
    }
    getLayers() {
      return [...this.layers];
    }
    getSelection() {
      return [...this.selection];
    }
  }
  class FakeMapEditor extends HTMLElement {
    editor = new FakeEditor();
    loaded: File[] = [];
    connectedCallback() {
      queueMicrotask(() => this.dispatchEvent(new CustomEvent('editor-ready', { detail: { editor: this.editor } })));
    }
    async loadFiles(files: File[]) {
      this.loaded.push(...files);
    }
  }
  if (!customElements.get('map-editor')) customElements.define('map-editor', FakeMapEditor);
  return {};
});

const { MapEditorView, useLayers, useSelection } = await import('../src/index.js');
type Exposed = import('../src/index.js').MapEditorViewExposed;
type Fake = HTMLElement & { editor: { emit(t: string, p: unknown): void; layers: Array<{ id: string }>; selection: unknown[]; listeners: Map<string, Set<unknown>> }; basemap: string; ui: string; storageKey: string; center: string; zoom: number; snapping: unknown; searchSources: string; theme?: string; loaded: File[] };

let app: App | null = null;
let container: HTMLDivElement;
const mount = (root: Parameters<typeof createApp>[0]) => {
  container = document.createElement('div');
  document.body.appendChild(container);
  app = createApp(root);
  app.mount(container);
};
const fake = () => container.querySelector('map-editor') as unknown as Fake;
const flush = async () => {
  await new Promise((r) => setTimeout(r, 0));
  await nextTick();
};

afterEach(() => {
  app?.unmount();
  app = null;
  container.remove();
});

describe('<MapEditorView> (Vue)', () => {
  it('crea <map-editor> con las opciones, emite ready y lo quita al desmontar', async () => {
    const onReady = vi.fn();
    const view = ref<Exposed | null>(null);
    const show = ref(true);
    mount(defineComponent({ setup: () => () => (show.value ? h(MapEditorView, { ref: view, storageKey: 'obras', basemap: 'pnoa', center: [-3.7, 40.4], zoom: 12, searchSources: ['cartociudad', 'ngbe'], onReady }) : h('div')) }));
    await flush();
    const el = fake();
    expect([el.storageKey, el.basemap, el.center, el.zoom, el.searchSources]).toEqual(['obras', 'pnoa', '-3.7,40.4', 12, 'cartociudad ngbe']);
    expect(onReady).toHaveBeenCalledWith(el.editor);
    expect(view.value!.editor).toBe(el.editor);
    expect(view.value!.element).toBe(el);
    const file = new File(['{}'], 'a.geojson');
    await view.value!.loadFiles([file]);
    expect(el.loaded).toEqual([file]);
    show.value = false;
    await nextTick();
    expect(container.querySelector('map-editor')).toBeNull();
  });

  it('propiedades en caliente, eventos y estado expuesto', async () => {
    const basemap = ref('osm');
    const theme = ref<'dark' | undefined>(undefined);
    const snapping = ref({ zTolerance: 0.5 });
    const onSelection = vi.fn();
    const view = ref<Exposed | null>(null);
    mount(defineComponent({ setup: () => () => h(MapEditorView, { ref: view, basemap: basemap.value, theme: theme.value, snapping: snapping.value, onSelectionChange: onSelection }) }));
    await flush();
    const el = fake();
    basemap.value = 'pnoa';
    theme.value = 'dark';
    snapping.value = { zTolerance: 1 };
    await nextTick();
    expect(fake()).toBe(el);
    expect(el.basemap).toBe('pnoa');
    expect(el.getAttribute('theme')).toBe('dark');
    expect(el.snapping).toEqual({ zTolerance: 1 });
    el.dispatchEvent(new CustomEvent('selection-change', { detail: { selection: [{ layerId: 'l', featureId: 'f' }] } }));
    expect(onSelection).toHaveBeenCalledWith([{ layerId: 'l', featureId: 'f' }]);
    expect(view.value!.selection).toEqual([{ layerId: 'l', featureId: 'f' }]);
    el.dispatchEvent(new CustomEvent('layers-change', { detail: { layers: [{ id: 'x' }] } }));
    expect(view.value!.layers).toEqual([{ id: 'x' }]);
  });

  it('useLayers y useSelection siguen al editor y dejan de escuchar al desmontar', async () => {
    const editor = shallowRef<Parameters<typeof useLayers>[0]['value']>(null);
    let state: { layers: unknown[]; selection: unknown[] } = { layers: [], selection: [] };
    const Panel = defineComponent({
      setup() {
        const layers = useLayers(editor);
        const selection = useSelection(editor);
        return () => {
          state = { layers: layers.value, selection: selection.value };
          return h('span');
        };
      },
    });
    mount(defineComponent({ setup: () => () => [h(MapEditorView, { onReady: (e: typeof editor.value) => (editor.value = e) }), h(Panel)] }));
    await flush();
    const ed = fake().editor;
    ed.layers = [{ id: 'a' }];
    ed.emit('layers-changed', {});
    ed.selection = [{ layerId: 'a', featureId: '1' }];
    ed.emit('selection-changed', {});
    await nextTick();
    expect(state).toEqual({ layers: [{ id: 'a' }], selection: [{ layerId: 'a', featureId: '1' }] });
    app!.unmount();
    app = null;
    expect(ed.listeners.get('layers-changed')?.size ?? 0).toBe(0);
    container = document.createElement('div');
  });
});
