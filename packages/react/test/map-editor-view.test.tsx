import { act, createRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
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
    basemap = '';
    ui = '';
    storageKey = '';
    snapping: unknown;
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
type Handle = import('../src/index.js').MapEditorViewHandle;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const mount = async (node: ReactNode) => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(node));
};
const fake = () => container.querySelector('map-editor') as unknown as HTMLElement & { editor: { emit(t: string, p: unknown): void; layers: Array<{ id: string }>; selection: unknown[] }; basemap: string; ui: string; storageKey: string; center: string; zoom: number; snapping: unknown; searchSources: string; loaded: File[] };

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe('<MapEditorView>', () => {
  it('crea <map-editor> con las opciones, avisa cuando está listo y lo quita al desmontar', async () => {
    const onReady = vi.fn();
    const ref = createRef<Handle>();
    await mount(<MapEditorView ref={ref} storageKey="obras" basemap="pnoa" center={[-3.7, 40.4]} zoom={12} searchSources={['cartociudad', 'ngbe']} onReady={onReady} />);
    const el = fake();
    expect(el).toBeTruthy();
    expect([el.storageKey, el.basemap, el.center, el.zoom, el.searchSources]).toEqual(['obras', 'pnoa', '-3.7,40.4', 12, 'cartociudad ngbe']);
    expect(onReady).toHaveBeenCalledWith(el.editor);
    expect(ref.current!.editor).toBe(el.editor);
    expect(ref.current!.element).toBe(el);
    const file = new File(['{}'], 'a.geojson');
    await ref.current!.loadFiles([file]);
    expect(el.loaded).toEqual([file]);
    await act(async () => root.render(<div />));
    expect(container.querySelector('map-editor')).toBeNull();
  });

  it('propiedades en caliente y eventos con las funciones más recientes', async () => {
    const first = vi.fn();
    const second = vi.fn();
    const onLayers = vi.fn();
    await mount(<MapEditorView basemap="osm" ui="toolbar" snapping={{ zTolerance: 0.5 }} onSelectionChange={first} onLayersChange={onLayers} />);
    const el = fake();
    await act(async () => root.render(<MapEditorView basemap="pnoa" ui="toolbar layers" snapping={{ zTolerance: 0.5 }} onSelectionChange={second} onLayersChange={onLayers} />));
    expect(fake()).toBe(el); // no se vuelve a crear
    expect([el.basemap, el.ui]).toEqual(['pnoa', 'toolbar layers']);
    el.dispatchEvent(new CustomEvent('selection-change', { detail: { selection: [{ layerId: 'l', featureId: 'f' }] } }));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith([{ layerId: 'l', featureId: 'f' }]);
    el.dispatchEvent(new CustomEvent('layers-change', { detail: { layers: [] } }));
    expect(onLayers).toHaveBeenCalledWith([]);
  });

  it('useLayers y useSelection siguen al editor', async () => {
    let seen: { layers: unknown[]; selection: unknown[] } = { layers: [], selection: [] };
    function Panel({ editor }: { editor: Parameters<typeof useLayers>[0] }) {
      seen = { layers: useLayers(editor), selection: useSelection(editor) };
      return null;
    }
    function App() {
      const [editor, setEditor] = useState<Parameters<typeof useLayers>[0]>(null);
      return (
        <>
          <MapEditorView onReady={setEditor} />
          <Panel editor={editor} />
        </>
      );
    }
    await mount(<App />);
    const ed = fake().editor;
    expect(seen.layers).toEqual([]);
    await act(async () => {
      ed.layers = [{ id: 'a' }];
      ed.emit('layers-changed', {});
    });
    expect(seen.layers).toEqual([{ id: 'a' }]);
    await act(async () => {
      ed.selection = [{ layerId: 'a', featureId: '1' }];
      ed.emit('selection-changed', {});
    });
    expect(seen.selection).toEqual([{ layerId: 'a', featureId: '1' }]);
  });
});
