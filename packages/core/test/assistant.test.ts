import type { Point, Polygon } from 'geojson';
import { AssistantSession, assistantSystemPrompt } from '../src/ai/session.js';
import { ASSISTANT_TOOLS, getAssistantTool, ToolError, type AssistantHost, type ToolContext } from '../src/ai/tools.js';
import { providerFetch } from '../src/ai/fetch.js';
import { OpenAiProvider } from '../src/ai/openai.js';
import { AnthropicProvider, dropImages as dropAnthropicImages } from '../src/ai/anthropic.js';
import { createProvider, isAssistantConfigured, defaultAssistantSettings, upgradeAssistantSettings } from '../src/ai/providers.js';
import { ProviderError, type AssistantTurn, type ChatProvider, type Conversation, type TurnInput } from '../src/ai/types.js';
import { ALGORITHMS } from '../src/processing/algorithms.js';
import { FeatureStore } from '../src/store/store.js';
import { tr } from '../src/messages/index.js';
import { hasMessage } from '../src/i18n.js';
import type { FeatureRef } from '../src/types.js';
import type { EditOps } from '../src/edit/ops.js';
import type { AssistantEditor } from '../src/ai/tool-kit.js';
import type { ValidationIssue } from '../src/quality/types.js';
import { toMercator } from '../src/geom/coords.js';
import { gridStepFor, lngLatToPixel, pixelToLngLat } from '../src/map/capture.js';
import { imageCoordsFor } from '../src/ai/tools-vision.js';
import '../src/messages/index.js';
import type { TerrainConfig } from '../src/elevation/configs.js';
import { findLayerByName, matchWhere } from '../src/elevation/run.js';

const sq = (x: number, y: number, s: number): Polygon => ({ type: 'Polygon', coordinates: [[[x, y], [x + s, y], [x + s, y + s], [x, y + s], [x, y]]] });

/** Editor falso: un `FeatureStore` y la selección; los procesos se registran sin ejecutarse. */
function fakeHost() {
  const store = new FeatureStore();
  let selection: FeatureRef[] = [];
  let active: string | null = null;
  const processes: Array<{ id: string; values: Record<string, unknown> }> = [];
  const edits: EditOps[] = [];
  let rasters = [{ id: 'pnoa', title: 'Ortofoto PNOA', kind: 'wmts', visible: false, opacity: 1 }];
  const listeners = new Set<(m: { level: string; text: string }) => void>();
  const src = { format: 'memory' as const, crs: 'EPSG:4326', hasZ: false };
  // Unos 100 m de lado a 40° N (0,001°); la de «c» es el doble
  store.addLayer({
    id: 'parcelas',
    name: 'Parcelas',
    source: src,
    fields: [
      { name: 'uso', type: 'string' },
      { name: 'valor', type: 'number' },
    ],
    features: [
      { internalId: 'a', geometry: sq(0, 40, 0.001), properties: { uso: 'Rústico', valor: 10 } },
      { internalId: 'b', geometry: sq(0.002, 40, 0.001), properties: { uso: 'urbano', valor: 20 } },
      { internalId: 'c', geometry: sq(0.004, 40, 0.002), properties: { uso: 'rustico', valor: null } },
    ],
  });
  store.addLayer({ id: 'bloq', name: 'Bloqueada', source: src, editable: false, fields: [{ name: 'x', type: 'string' }], features: [{ geometry: { type: 'Point', coordinates: [0, 40] }, properties: { x: '1' } }] });
  const ids = (layer: string) => store.getFeatures(layer).map((f) => f.id);
  const host: AssistantHost = {
    store,
    getLayers: () => store.getLayers(),
    getLayer: (id) => store.getLayer(id),
    getActiveLayerId: () => active,
    setActiveLayer: (id) => (active = id),
    getSelection: () => [...selection],
    setSelection: (refs) => (selection = refs.filter((r) => store.getFeature(r.layerId, r.featureId))),
    createLayer: (name, kind, opts) => store.addLayer({ name, source: { ...src, hasZ: !!opts?.hasZ }, geometryKind: kind, fields: opts?.fields ?? [] }),
    removeLayer: (id) => store.removeLayer(id),
    setLayerVisible: (id, visible) => store.updateLayer(id, { visible }),
    getLayerGroups: () => store.getGroups().map((g) => ({ id: g.id, name: g.name, layers: store.groupLayers(g.id) })),
    setLayerGroupVisible: (id, visible) => store.groupLayers(id).forEach((l) => store.updateLayer(l, { visible })),
    getRasterLayers: () => rasters,
    setRasterVisible: (id, visible) => (rasters = rasters.map((r) => (r.id === id ? { ...r, visible } : r))),
    setLayerFields: (id, fields) => store.transact('campos', (tx) => tx.setFields(id, fields)),
    applyEdit: (ops) => {
      edits.push(ops);
      const out: FeatureRef[] = [];
      store.transact(ops.label, (tx) => {
        ops.remove?.forEach((r) => tx.delete(r.layerId, r.featureId));
        ops.update?.forEach((u) => (tx.setGeometry(u.layerId, u.featureId, u.geometry), out.push({ layerId: u.layerId, featureId: u.featureId })));
        ops.add?.forEach((a) => out.push({ layerId: a.layerId, featureId: tx.add(a.layerId, a.geometry, a.properties ?? {}) }));
      });
      if ((ops.select ?? 'result') === 'result' && out.length) selection = out;
      return out;
    },
    runProcess: async (id, values, ctx) => {
      processes.push({ id, values });
      for (const f of [0, 0.001, 0.25, 0.5, 1]) ctx?.onProgress?.(f);
      if (id === 'fail') return null;
      if (values['DISTANCE'] === -1) {
        listeners.forEach((l) => l({ level: 'warning', text: 'Distancia no válida' }));
        return null;
      }
      return { kind: 'selection', count: 2 };
    },
    selectConnected: async () => {
      throw new Error('No hay topología');
    },
    undo: () => store.undo(),
    redo: () => store.redo(),
    canUndo: () => store.canUndo(),
    canRedo: () => store.canRedo(),
    onMessage: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    getViewExtent: () => [0, 40, 1, 41],
    getScale: () => 5000,
    zoomTo: () => {},
  };
  return { host, store, processes, ids, edits };
}

const ctxOf = (host: AssistantHost, confirmAbove = 50): ToolContext => ({ host, confirmAbove });
const call = async (host: AssistantHost, name: string, args: Record<string, unknown>) => getAssistantTool(name)!.run(args, ctxOf(host));

describe('herramientas del asistente', () => {
  it('todas tienen nombre en los dos idiomas y un esquema de objeto', () => {
    for (const t of ASSISTANT_TOOLS) {
      expect(hasMessage(`core.ai.tool.${t.spec.name}`), t.spec.name).toBe(true);
      expect(t.spec.parameters.type).toBe('object');
      expect(t.spec.name).toMatch(/^[a-z_]+$/);
    }
    expect(assistantSystemPrompt('es')).toContain('Español');
  });

  it('get_map_state resume capas, campos y selección', async () => {
    const { host } = fakeHost();
    host.setSelection([{ layerId: 'parcelas', featureId: 'a' }]);
    const out = (await call(host, 'get_map_state', {})).data as { layers: Array<{ id: string; features: number; fields: unknown[] }>; selection: Array<{ count: number }> };
    expect(out.layers.map((l) => l.id)).toEqual(['parcelas', 'bloq']);
    expect(out.layers[0]!.features).toBe(3);
    expect(out.selection[0]!.count).toBe(1);
    expect(out.layers[0]!.fields).toBe('uso:string, valor:number');
    expect(out).toMatchObject({ layers_total: 2, image_layers: [{ id: 'pnoa', title: 'Ortofoto PNOA', visible: false }], groups: [] });
  });

  it('get_map_state con muchas capas: siempre todas (sin campos si no caben, y por páginas), get_layer da los campos', async () => {
    const { host, store } = fakeHost();
    const fields = Array.from({ length: 30 }, (_, i) => ({ name: `campo_largo_${i}`, type: 'string' as const }));
    for (let i = 0; i < 160; i++) store.addLayer({ id: `l${i}`, name: `Capa ${i}`, source: { format: 'memory', crs: 'EPSG:4326', hasZ: false }, geometryKind: 'Point', fields, features: [] });
    const out = (await call(host, 'get_map_state', {})).data as { layers: Array<{ id: string; fields?: string }>; layers_total: number; fields_omitted?: boolean; layer_offset?: number };
    expect(out.layers).toHaveLength(150);
    expect(out).toMatchObject({ layers_total: 162, fields_omitted: true, layer_offset: 0 });
    expect(out.layers[0]!.fields).toBeUndefined();
    expect(JSON.stringify(out).length).toBeLessThan(20000);
    const rest = (await call(host, 'get_map_state', { layer_offset: 150 })).data as { layers: Array<{ id: string }> };
    expect(rest.layers).toHaveLength(12);
    expect(new Set([...out.layers, ...rest.layers].map((l) => l.id)).size).toBe(162);
    const detail = (await call(host, 'get_layer', { layer: 'Capa 159' })).data as { fields: unknown[]; features: number };
    expect(detail.fields).toHaveLength(30);
    expect(detail.features).toBe(0);
    await expect(call(host, 'get_layer', { layer: 'nada' })).rejects.toThrow(/162 layers, see get_map_state/);
  });

  it('set_layer_visibility: capas, grupos y capas de imagen, varias a la vez', async () => {
    const { host, store } = fakeHost();
    const g = store.addGroup('Catastro', ['parcelas', 'bloq'])!;
    await call(host, 'set_layer_visibility', { layer: 'catastro', visible: false });
    expect([store.getLayer('parcelas')!.visible, store.getLayer('bloq')!.visible]).toEqual([false, false]);
    const out = await call(host, 'set_layer_visibility', { layers: ['Ortofoto PNOA', g.id, 'Parcelas'], visible: true });
    expect(out.summary).toBe('3 capas visibles');
    expect(host.getRasterLayers()[0]!.visible).toBe(true);
    expect(store.getLayer('bloq')!.visible).toBe(true);
    await expect(call(host, 'set_layer_visibility', { layer: 'nada', visible: true })).rejects.toThrow(/not found/);
  });

  it('get_features filtra por atributos (sin acentos ni mayúsculas) y por área', async () => {
    const { host } = fakeHost();
    const rustic = (await call(host, 'get_features', { layer: 'parcelas', where: [{ field: 'uso', op: '=', value: 'RUSTICO' }] })).data as { total: number; features: Array<{ id: string; geometry: { area_m2: number } }> };
    expect(rustic.features.map((f) => f.id)).toEqual(['a', 'c']);
    expect(rustic.features[0]!.geometry.area_m2).toBeGreaterThan(8000);
    const big = (await call(host, 'get_features', { layer: 'Parcelas', where: [{ field: '$area', op: '>', value: '20000' }] })).data as { total: number };
    expect(big.total).toBe(1);
    const empty = (await call(host, 'get_features', { layer: 'parcelas', where: [{ field: 'valor', op: 'is_empty' }, { field: 'valor', op: '>=', value: 20 }], match: 'any' })).data as { total: number };
    expect(empty.total).toBe(2);
    await expect(call(host, 'get_features', { layer: 'parcelas', where: [{ field: 'nada', op: '=' }] })).rejects.toThrow(ToolError);
    await expect(call(host, 'get_features', { layer: 'otra' })).rejects.toThrow(/Layer not found.*Parcelas/);
  });

  it('select_features: nueva, añadir, quitar e invertir', async () => {
    const { host } = fakeHost();
    await call(host, 'select_features', { layer: 'parcelas', where: [{ field: 'uso', op: 'contains', value: 'rust' }] });
    expect(host.getSelection().map((r) => r.featureId)).toEqual(['a', 'c']);
    await call(host, 'select_features', { layer: 'parcelas', ids: ['c'], method: 'remove' });
    expect(host.getSelection().map((r) => r.featureId)).toEqual(['a']);
    await call(host, 'select_features', { layer: 'parcelas', method: 'invert' });
    expect(host.getSelection().map((r) => r.featureId)).toEqual(['b', 'c']);
    await call(host, 'clear_selection', {});
    expect(host.getSelection()).toEqual([]);
    await expect(call(host, 'select_connected', {})).rejects.toThrow('No hay topología');
  });

  it('set_attributes cambia valores en un paso de deshacer, con medidas y tipos', async () => {
    const { host, store } = fakeHost();
    const out = await call(host, 'set_attributes', { layer: 'parcelas', all: true, values: [{ field: 'valor', measure: 'area', decimals: 0 }, { field: 'uso', value: 'nuevo' }] });
    expect((out.data as { changed: number }).changed).toBe(3);
    const a = store.getFeature('parcelas', 'a')!;
    expect(a.properties['uso']).toBe('nuevo');
    expect(Number.isInteger(a.properties['valor'])).toBe(true);
    store.undo();
    expect(store.getFeature('parcelas', 'a')!.properties['uso']).toBe('Rústico');
    await call(host, 'set_attributes', { layer: 'parcelas', ids: ['b'], values: [{ field: 'valor', value: '3,5' }] });
    expect(store.getFeature('parcelas', 'b')!.properties['valor']).toBe(3.5);
    await expect(call(host, 'set_attributes', { layer: 'parcelas', values: [{ field: 'uso', value: 'x' }] })).rejects.toThrow(/which features/);
    await expect(call(host, 'set_attributes', { layer: 'bloq', all: true, values: [{ field: 'x', value: '2' }] })).rejects.toThrow(/locked/);
  });

  it('pide confirmación al borrar y al editar más entidades del límite', () => {
    const { host } = fakeHost();
    const del = getAssistantTool('delete_features')!;
    expect(del.confirm!({ layer: 'parcelas', ids: ['a'] }, ctxOf(host))).toMatch(/1 entidad/);
    const set = getAssistantTool('set_attributes')!;
    expect(set.confirm!({ layer: 'parcelas', all: true, values: [] }, ctxOf(host, 50))).toBeNull();
    expect(set.confirm!({ layer: 'parcelas', all: true, values: [] }, ctxOf(host, 2))).toMatch(/3 entidades/);
    expect(getAssistantTool('delete_layer')!.confirm!({ layer: 'parcelas' }, ctxOf(host))).toMatch(/Parcelas/);
  });

  it('delete_features, create_layer, add_fields y deshacer', async () => {
    const { host, store, ids } = fakeHost();
    await call(host, 'delete_features', { layer: 'parcelas', where: [{ field: 'valor', op: 'is_empty' }] });
    expect(ids('parcelas')).toEqual(['a', 'b']);
    await call(host, 'undo', {});
    expect(ids('parcelas')).toEqual(['a', 'b', 'c']);
    const created = (await call(host, 'create_layer', { name: 'Pozos', geometry: 'Point', fields: [{ name: 'prof', type: 'number' }] })).data as { id: string };
    expect(store.getLayer(created.id)!.fields).toEqual([{ name: 'prof', type: 'number' }]);
    await call(host, 'add_fields', { layer: 'Pozos', fields: [{ name: 'estado', type: 'string' }] });
    expect(store.getLayer(created.id)!.fields.map((f) => f.name)).toEqual(['prof', 'estado']);
    await expect(call(host, 'add_fields', { layer: 'Pozos', fields: [{ name: 'prof', type: 'string' }] })).rejects.toThrow(/already exists/);
  });

  it('describe todos los procesos y resuelve sus capas por nombre', async () => {
    const { host, processes } = fakeHost();
    for (const alg of ALGORITHMS) {
      const d = (await call(host, 'describe_process', { id: alg.id })).data as { params: Array<{ name: string; label: string }> };
      expect(d.params.length).toBe(alg.params.length);
    }
    const list = (await call(host, 'list_processes', { group: 'selection' })).data as Array<{ id: string }>;
    expect(list.length).toBeGreaterThan(0);
    const out = await call(host, 'run_process', { id: 'buffer', params: '{"INPUT": {"layer": "Parcelas", "selected_only": true}, "distance": 5}' });
    expect(processes[0]).toEqual({ id: 'buffer', values: { INPUT: { layer: 'parcelas', selectedOnly: true }, DISTANCE: 5 } });
    expect(out.data).toEqual({ selected: 2 });
    await expect(call(host, 'run_process', { id: 'buffer', params: { INPUT: 'parcelas', DISTANCE: -1 } })).rejects.toThrow('Distancia no válida');
    await expect(call(host, 'run_process', { id: 'buffer', params: { NOPE: 1 } })).rejects.toThrow(/Unknown parameter/);
    await expect(call(host, 'run_process', { id: 'nada' })).rejects.toThrow(/Unknown process/);
  });
});

/** Proveedor falso: devuelve los turnos indicados y guarda lo que recibe. */
function scripted(turns: Array<AssistantTurn | Error>) {
  const inputs: TurnInput[] = [];
  const provider: ChatProvider = {
    listModels: async () => [],
    createConversation: (): Conversation => ({
      send: async (input, opts) => {
        inputs.push(input);
        const t = turns.shift();
        if (!t) throw new Error('sin más turnos');
        if (t instanceof Error) throw t;
        if (t.text) opts?.onText?.(t.text);
        for (const c of t.toolCalls) opts?.onToolCall?.(c.name);
        return t;
      },
    }),
  };
  return { provider, inputs };
}

/** Editor completo falso para las herramientas de estilo, validación, servicios y edición: registra las llamadas. */
function withEditor() {
  const f = fakeHost();
  const calls: Array<[string, unknown[]]> = [];
  const rec = (name: string, ret?: (...args: never[]) => unknown) => (...args: unknown[]) => {
    calls.push([name, args]);
    return ret ? (ret as (...a: unknown[]) => unknown)(...args) : undefined;
  };
  let ran = false;
  let issues: ValidationIssue[] = [
    { id: 'i1', rule: 'duplicate-vertex', severity: 'warning', layerId: 'parcelas', featureId: 'a', location: [0, 40], message: 'Vértice repetido', fixable: true },
    { id: 'i2', rule: 'duplicate-vertex', severity: 'warning', layerId: 'parcelas', featureId: 'b', location: [0.002, 40], message: 'Vértice repetido', fixable: true },
    { id: 'i3', rule: 'polygon-overlap', severity: 'error', layerId: 'parcelas', featureId: 'c', location: [0.004, 40], message: 'Solape', fixable: true },
  ];
  let tool = 'select';
  // 1000×500 px sobre 0,02° × 0,01° a 40° N (unos 1,7 m/píxel)
  const capture = { data: 'QUJD', mediaType: 'image/jpeg', grid: 'pixels' as const, width: 1000, height: 500, gridStep: 100, metresPerPixel: 1.7, extent: [0, 40, 0.02, 40.01], corners: [toMercator([0, 40.01]), toMercator([0.02, 40.01]), toMercator([0, 40])] };
  let picked: { coord: number[]; snap: { layerId: string; featureId: string; type: string } | null } | null = null;
  const editor = {
    updateLayer: rec('updateLayer', (id: string, patch: never) => f.store.updateLayer(id, patch)),
    setLayerThematic: rec('setLayerThematic'),
    setLayerLabel: rec('setLayerLabel'),
    setLayerScaleRange: rec('setLayerScaleRange'),
    validate: rec('validate', async () => {
      ran = true;
    }),
    getValidationSummary: () => ({ ran, errors: issues.filter((i) => i.severity === 'error').length, warnings: issues.filter((i) => i.severity === 'warning').length, ignored: 0, fixable: issues.length, layerIds: ['parcelas'] }),
    getIssues: () => issues,
    getIssue: (id: string) => issues.find((i) => i.id === id) ?? null,
    fixIssues: rec('fixIssues', (ids: string[]) => {
      issues = issues.filter((i) => !ids.includes(i.id));
      return ids.length;
    }),
    getIssueFixOptions: () => [{ label: 'Pierde «c»', layerId: 'parcelas', featureId: 'c', disabled: null }],
    applyIssueFixOption: rec('applyIssueFixOption', () => true),
    exportLayer: rec('exportLayer', async () => ({ fileName: 'parcelas.gpkg', data: new Uint8Array([1, 2, 3]), mimeType: 'application/geopackage+sqlite3', warnings: [] })),
    offsetSelection: rec('offsetSelection', (o: { distance: number }) => (o.distance === 0 ? [] : f.host.getSelection())),
    setTool: rec('setTool', (id: string) => (tool = id)),
    getToolUnavailableReason: (id: string) => (id === 'draw-point' ? 'Dibujar punto: la capa activa no es de puntos' : null),
    identify: async () => [{ layerId: 'pnoa', title: 'Ortofoto PNOA', kind: 'wms', empty: true }],
    catastroAt: async () => ({ candidates: [], rc: null, errors: [] }),
    basemaps: [{ id: 'osm', name: 'OpenStreetMap', group: 'base' }, { id: 'pnoa', name: 'Ortofoto', group: 'base' }],
    getBasemap: () => 'osm',
    setBasemap: rec('setBasemap'),
    pickPoint: rec('pickPoint', async () => picked),
    getSnapConfig: () => ({ tolerancePx: 10 }),
    captureView: rec('captureView', async () => capture),
    segmentAt: rec('segmentAt', async (pts: Array<{ lngLat: number[]; positive?: boolean }>) => {
      const [x, y] = pts[0]!.lngLat as [number, number];
      if (x > 0.015) throw new Error('No se ha encontrado ningún objeto ahí.');
      const d = 0.0001;
      return { polygon: { type: 'Polygon', coordinates: [[[x - d, y - d], [x + d, y - d], [x + d, y + d], [x - d, y + d], [x - d, y - d]]] }, area: 150, touchesEdge: false, squared: true, snapped: 0 };
    }),
    // Pega a 0,01 / 40,005 lo que quede a menos de `tol` metros (aprox.)
    snapToVertices: (coords: number[][], tol: number) => {
      let snapped = 0;
      const out = coords.map((c) => {
        const d = Math.hypot((c[0]! - 0.01) * 85000, (c[1]! - 40.005) * 111000);
        if (d > tol) return c;
        snapped++;
        return [0.01, 40.005];
      });
      return { coords: out, snapped };
    },
  };
  f.host.editor = editor as unknown as AssistantEditor;
  f.host.catalog = async () => ({
    version: 1,
    services: [
      { id: 'pnoa', kind: 'wmts', url: 'https://www.ign.es/wmts/pnoa-ma', title: 'Ortofotos PNOA', organism: 'IGN', layers: [{ name: 'OI.OrthoimageCoverage', title: 'Ortofoto PNOA máxima actualidad' }] },
      { id: 'cat', kind: 'wms', url: 'https://ovc.catastro.meh.es/cartografia/INSPIRE/spadgcwms.aspx', title: 'Catastro', organism: 'DG Catastro', layers: [{ name: 'CP.CadastralParcel', title: 'Parcela catastral' }] },
    ],
  });
  return { ...f, calls, tool: () => tool, pick: (p: typeof picked) => (picked = p) };
}

describe('herramientas del asistente: estilo, validación, servicios y edición', () => {
  it('sin el editor completo responden que no están disponibles', async () => {
    const { host } = fakeHost();
    await expect(call(host, 'validation', { action: 'summary' })).rejects.toThrow(/not available/);
  });

  it('style_layer cambia colores, temático y etiquetas y devuelve el estilo anterior', async () => {
    const { host, calls, store } = withEditor();
    const out = await call(host, 'style_layer', { layer: 'Parcelas', style: { color: '#ff0000', fill_opacity: 0.3 }, thematic: { kind: 'categories', field: 'uso' }, labels: { text: '{uso}', size: 14 } });
    expect(store.getLayer('parcelas')!.style.color).toBe('#ff0000');
    expect(store.getLayer('parcelas')!.style.fillOpacity).toBe(0.3);
    expect(calls.find((c) => c[0] === 'setLayerThematic')![1]).toEqual(['parcelas', { kind: 'categories', field: 'uso' }]);
    expect(calls.find((c) => c[0] === 'setLayerLabel')![1][1]).toMatchObject({ text: '{uso}', size: 14 });
    expect(out.data).toHaveProperty('before');
    await expect(call(host, 'style_layer', { layer: 'parcelas', style: { color: 'rojo' } })).rejects.toThrow(/colour/i);
    await expect(call(host, 'style_layer', { layer: 'parcelas', labels: { text: '{nombre}' } })).rejects.toThrow(/nombre/);
    await expect(call(host, 'style_layer', { layer: 'parcelas', thematic: { kind: 'ranges', field: 'uso' } })).rejects.toThrow(/numeric/);
  });

  it('style_layer vuelve al estilo anterior si el mapa no lo admite', async () => {
    const { host, store } = withEditor();
    const before = structuredClone(store.getLayer('parcelas')!.style);
    let warn: ((m: { level: 'warning'; text: string }) => void) | null = null;
    const onMessage = host.onMessage;
    host.onMessage = (fn) => {
      warn = fn as typeof warn;
      return onMessage(fn);
    };
    const editor = host.editor as unknown as { updateLayer: (id: string, patch: never) => void };
    const update = editor.updateLayer;
    let first = true;
    editor.updateLayer = (id, patch) => {
      update(id, patch);
      // el renderizador avisa al aplicar el primer cambio (no al restaurar)
      if (first) warn?.({ level: 'warning', text: tr('core.style.invalid', { layer: 'Parcelas', error: 'expresión no válida' }) });
      first = false;
    };
    await expect(call(host, 'style_layer', { layer: 'parcelas', style: { color: '#00ff00', width: 4 } })).rejects.toThrow(/previous one was kept: expresión no válida/);
    expect(store.getLayer('parcelas')!.style).toEqual(before);
  });

  it('validation: ejecuta, lista, arregla las automáticas y elige opción en las manuales', async () => {
    const { host, calls } = withEditor();
    await expect(call(host, 'validation', { action: 'list' })).rejects.toThrow(/first/);
    const run = await call(host, 'validation', { action: 'run' });
    expect(run.data).toMatchObject({ errors: 1, warnings: 2 });
    const list = (await call(host, 'validation', { action: 'list', rule: 'duplicate-vertex' })).data as { total: number };
    expect(list.total).toBe(2);
    const tool = getAssistantTool('validation')!;
    expect(tool.confirm!({ action: 'fix', all: true }, ctxOf(host, 1))).toMatch(/2 errores/);
    const fix = (await call(host, 'validation', { action: 'fix', all: true })).data as { fixed: number; need_choice: number };
    expect(fix).toMatchObject({ fixed: 2, need_choice: 1 });
    expect(calls.find((c) => c[0] === 'fixIssues')![1][0]).toEqual(['i1', 'i2']);
    await expect(call(host, 'validation', { action: 'fix', ids: ['i3'] })).rejects.toThrow(/options/);
    const opts = (await call(host, 'validation', { action: 'options', issue: 'i3' })).data as { options: unknown[] };
    expect(opts.options).toHaveLength(1);
    await call(host, 'validation', { action: 'choose', issue: 'i3', option: 0 });
    expect(calls.some((c) => c[0] === 'applyIssueFixOption')).toBe(true);
  });

  it('search_catalog busca capas en el catálogo de servicios', async () => {
    const { host } = withEditor();
    const out = (await call(host, 'search_catalog', { query: 'ortofoto' })).data as { total: number; results: Array<{ kind: string; url: string }> };
    expect(out.total).toBeGreaterThan(0);
    expect(out.results[0]).toMatchObject({ kind: 'wmts', url: 'https://www.ign.es/wmts/pnoa-ma' });
  });

  it('point_info da las entidades del punto y lo que dicen las capas de imagen', async () => {
    const { host } = withEditor();
    const out = (await call(host, 'point_info', { lng: 0.0005, lat: 40.0005 })).data as { features: Array<{ id: string; distance_m: number }>; image_layers: unknown[] };
    expect(out.features.map((x) => x.id)).toContain('a');
    expect(out.features[0]!.distance_m).toBe(0);
    expect(out.image_layers).toHaveLength(1);
    await expect(call(host, 'point_info', { lng: 500, lat: 40 })).rejects.toThrow(/degrees/);
  });

  it('map_view lista los mapas base y cambia de uno a otro', async () => {
    const { host, calls } = withEditor();
    const list = (await call(host, 'map_view', { action: 'basemap' })).data as { basemaps: unknown[] };
    expect(list.basemaps).toHaveLength(2);
    await call(host, 'map_view', { action: 'basemap', basemap: 'ortofoto' });
    expect(calls.find((c) => c[0] === 'setBasemap')![1]).toEqual(['pnoa']);
  });

  it('export prepara el fichero para que lo descargue el usuario', async () => {
    const { host } = withEditor();
    const out = await call(host, 'export', { layer: 'parcelas', format: 'gpkg' });
    expect(out.download).toMatchObject({ fileName: 'parcelas.gpkg' });
    expect(out.summary).toContain('parcelas.gpkg');
    await expect(call(host, 'export', { layer: 'parcelas', format: 'xls' })).rejects.toThrow(/Formats/);
  });

  it('edit_geometry selecciona las entidades indicadas y explica por qué no hace nada', async () => {
    const { host, calls } = withEditor();
    await expect(call(host, 'edit_geometry', { operation: 'offset', distance: 5 })).rejects.toThrow(/Nothing is selected/);
    const out = (await call(host, 'edit_geometry', { operation: 'offset', distance: 5, layer: 'parcelas', ids: ['a', 'b'] })).data as { input: number; result: number };
    expect(out).toMatchObject({ input: 2, result: 2 });
    expect(calls.find((c) => c[0] === 'offsetSelection')![1][0]).toMatchObject({ distance: 5, keepOriginal: true });
    await expect(call(host, 'edit_geometry', { operation: 'buffer' })).rejects.toThrow(/distance/);
    expect(getAssistantTool('edit_geometry')!.confirm!({ operation: 'offset', layer: 'parcelas', all: true }, ctxOf(host, 2))).toMatch(/3 entidades/);
  });

  it('set_tool activa herramientas interactivas o explica por qué no puede', async () => {
    const { host, tool } = withEditor();
    await call(host, 'set_tool', { tool: 'draw_line', layer: 'parcelas' });
    expect(tool()).toBe('draw-line');
    expect(host.getActiveLayerId()).toBe('parcelas');
    await expect(call(host, 'set_tool', { tool: 'draw_point' })).rejects.toThrow(/no es de puntos/);
  });
});

describe('herramientas del asistente: dibujar', () => {
  it('create_features crea con sus atributos, cierra anillos, pide nodos y deja seleccionado el resultado', async () => {
    const { host, store, edits } = withEditor();
    const ring = [[0.01, 40], [0.011, 40], [0.011, 40.001], [0.01, 40.001]];
    const out = await call(host, 'create_features', { layer: 'Parcelas', features: [{ geometry: { type: 'Polygon', coordinates: [ring] }, properties: { uso: 'huerto', Valor: '15' } }] });
    expect(out.data).toMatchObject({ layer: 'Parcelas', created: 1 });
    const id = (out.data as { ids: string[] }).ids[0]!;
    const f = store.getFeature('parcelas', id)!;
    expect((f.geometry as Polygon).coordinates[0]).toHaveLength(5);
    expect(f.properties).toMatchObject({ uso: 'huerto', valor: 15 });
    expect(edits.at(-1)!.node).toBe(true);
    expect(host.getSelection()).toEqual([{ layerId: 'parcelas', featureId: id }]);
  });

  it('create_features rechaza lo que no cabe: tipo de capa, capa bloqueada, campos y coordenadas', async () => {
    const { host } = withEditor();
    const pt = { type: 'Point', coordinates: [0, 40] };
    await expect(call(host, 'create_features', { layer: 'parcelas', features: [{ geometry: pt }] })).rejects.toThrow(/polygons/);
    await expect(call(host, 'create_features', { layer: 'bloq', features: [{ geometry: pt }] })).rejects.toThrow(/locked/);
    await expect(call(host, 'create_features', { layer: 'parcelas', features: [{ geometry: { type: 'Polygon', coordinates: [[[0, 40], [1, 40], [0, 40]]] } }] })).rejects.toThrow(/3 different/);
    await expect(call(host, 'create_features', { layer: 'parcelas', features: [{ geometry: { type: 'LineString', coordinates: [[0, 95], [1, 40]] } }] })).rejects.toThrow(/degrees/);
    const ring = [[0, 40], [0.001, 40], [0.001, 40.001]];
    await expect(call(host, 'create_features', { layer: 'parcelas', features: [{ geometry: { type: 'Polygon', coordinates: [ring] }, properties: { nombre: 'x' } }] })).rejects.toThrow(/nombre/);
  });

  it('create_shape: en un punto, girada, y una en cada entidad copiando campos', async () => {
    const { host, store } = withEditor();
    const out = await call(host, 'create_shape', { layer: 'parcelas', shape: 'circle', lng: 0.02, lat: 40, radius: 5, segments: 16, properties: { uso: 'pozo' } });
    const f = store.getFeature('parcelas', (out.data as { ids: string[] }).ids[0]!)!;
    expect((f.geometry as Polygon).coordinates[0]).toHaveLength(17);
    expect(f.properties['uso']).toBe('pozo');
    // Líneas: el contorno; una línea por rumbo no cabe en una capa de polígonos
    host.createLayer('Ejes', 'LineString');
    const ejes = host.getLayers().find((l) => l.name === 'Ejes')!.id;
    const sq = await call(host, 'create_shape', { layer: 'Ejes', shape: 'square', lng: 0.02, lat: 40, size: 10, rotation: 45 });
    expect(store.getFeature(ejes, (sq.data as { ids: string[] }).ids[0]!)!.geometry!.type).toBe('LineString');
    await expect(call(host, 'create_shape', { layer: 'parcelas', shape: 'line', lng: 0, lat: 40, length: 10, azimuth: 0 })).rejects.toThrow(/line layer/);
    await expect(call(host, 'create_shape', { layer: 'parcelas', shape: 'circle', radius: 3 })).rejects.toThrow(/pick_point/);
    await expect(call(host, 'create_shape', { layer: 'parcelas', shape: 'circle', lng: 0, lat: 40 })).rejects.toThrow(/radio/);
    // Un rectángulo sobre cada parcela «rústica», con su uso
    const each = await call(host, 'create_shape', { layer: 'parcelas', shape: 'rectangle', width: 4, height: 2, source_layer: 'parcelas', where: [{ field: 'valor', op: '>=', value: 10 }], copy_fields: ['uso'] });
    expect(each.data).toMatchObject({ created: 2 });
    const usos = (each.data as { ids: string[] }).ids.map((id) => store.getFeature('parcelas', id)!.properties['uso']);
    expect(usos.sort()).toEqual(['Rústico', 'urbano']);
  });

  it('edit_geometry: girar, escalar y sustituir la geometría de una entidad', async () => {
    const { host, store } = withEditor();
    const before = structuredClone(store.getFeature('parcelas', 'a')!.geometry as Polygon);
    await call(host, 'edit_geometry', { operation: 'rotate', layer: 'parcelas', ids: ['a'], angle: 90 });
    const rot = store.getFeature('parcelas', 'a')!.geometry as Polygon;
    expect(rot.coordinates[0]).toHaveLength(5);
    expect(rot.coordinates[0]![0]).not.toEqual(before.coordinates[0]![0]);
    await call(host, 'edit_geometry', { operation: 'scale', layer: 'parcelas', ids: ['b'], factor: 2 });
    const b = store.getFeature('parcelas', 'b')!.geometry as Polygon;
    const w = (p: Polygon) => Math.max(...p.coordinates[0]!.map((c) => c[0]!)) - Math.min(...p.coordinates[0]!.map((c) => c[0]!));
    expect(w(b)).toBeCloseTo(0.002, 6);
    await expect(call(host, 'edit_geometry', { operation: 'scale', layer: 'parcelas', ids: ['b'], factor: 0 })).rejects.toThrow(/greater/);
    const g = { type: 'Polygon', coordinates: [[[0, 40], [0.0005, 40], [0.0005, 40.0005], [0, 40.0005]]] };
    await call(host, 'edit_geometry', { operation: 'replace', layer: 'parcelas', ids: ['c'], geometry: g });
    expect((store.getFeature('parcelas', 'c')!.geometry as Polygon).coordinates[0]).toHaveLength(5);
    expect(store.getFeature('parcelas', 'c')!.properties['uso']).toBe('rustico');
    await expect(call(host, 'edit_geometry', { operation: 'replace', layer: 'parcelas', all: true, geometry: g })).rejects.toThrow(/exactly one/);
  });

  it('pick_point devuelve el punto tocado (ajustado) o que se canceló', async () => {
    const { host, pick } = withEditor();
    pick({ coord: [-3.70000012, 40.4, 655.2], snap: { layerId: 'parcelas', featureId: 'a', type: 'vertex' } });
    const out = await call(host, 'pick_point', { prompt: 'Toca el pozo' });
    expect(out.data).toEqual({ lng: -3.7000001, lat: 40.4, z: 655.2, snapped: { layer: 'Parcelas', feature_id: 'a', to: 'vertex' } });
    pick(null);
    expect((await call(host, 'pick_point', {})).data).toEqual({ cancelled: true });
  });
});

describe('herramientas del asistente: ver el mapa', () => {
  it('captura: píxel ↔ lon/lat ida y vuelta, y cuadrícula redonda', () => {
    const cap = { width: 1000, height: 500, corners: [toMercator([0, 40.01]), toMercator([0.02, 40.01]), toMercator([0, 40])] as [number[], number[], number[]] };
    const p = pixelToLngLat(cap, 500, 250);
    expect(p[0]).toBeCloseTo(0.01, 9);
    const back = lngLatToPixel(cap, p);
    expect(back[0]).toBeCloseTo(500, 6);
    expect(back[1]).toBeCloseTo(250, 6);
    expect(pixelToLngLat(cap, 0, 500)[1]).toBeCloseTo(40, 9);
    expect(gridStepFor(1536)).toBe(200);
    expect(gridStepFor(1000)).toBe(100);
    expect(gridStepFor(400)).toBe(50);
  });

  it('look_at_map devuelve la imagen y su escala, y avisa si hay que acercarse', async () => {
    const { host } = withEditor();
    const out = await call(host, 'look_at_map', {});
    expect(out.image).toEqual({ data: 'QUJD', mediaType: 'image/jpeg' });
    expect(out.data).toMatchObject({ width: 1000, height: 500, grid_step: 100, metres_per_pixel: 1.7, coordinates: { units: 'pixels', order: '[x, y]' } });
    expect((out.data as { warning?: string }).warning).toMatch(/zoom in/);
  });

  it('draw_from_image convierte píxeles en coordenadas, escuadra polígonos y pega a vértices cercanos', async () => {
    const { host, store, edits } = withEditor();
    await expect(call(host, 'draw_from_image', { layer: 'parcelas', features: [{ geometry: { type: 'Polygon', coordinates: [] } }] })).rejects.toThrow(/look_at_map/);
    const cap = (await call(host, 'look_at_map', {})).data as { capture_id: number };
    // Un cuadrilátero casi rectangular con una esquina en el centro de la imagen (0,01 / 40,005)
    const ring = [[500, 250], [600, 251], [601, 350], [499, 349], [500, 250]];
    const out = await call(host, 'draw_from_image', { layer: 'parcelas', capture_id: cap.capture_id, features: [{ geometry: { type: 'Polygon', coordinates: [ring] }, properties: { uso: 'casa' } }] });
    expect(out.data).toMatchObject({ created: 1, squared: true });
    expect((out.data as { vertices_snapped: number }).vertices_snapped).toBeGreaterThan(0);
    const f = store.getFeature('parcelas', (out.data as { ids: string[] }).ids[0]!)!;
    const pts = (f.geometry as Polygon).coordinates[0]!;
    expect(pts[0]).toEqual([0.01, 40.005]);
    // Esquinas en ángulo recto tras escuadrar (en metros locales)
    const m = pts.map((p) => [p[0]! * 85000, p[1]! * 111000]);
    const d1 = [m[1]![0]! - m[0]![0]!, m[1]![1]! - m[0]![1]!];
    const d2 = [m[2]![0]! - m[1]![0]!, m[2]![1]! - m[1]![1]!];
    expect(Math.abs(d1[0]! * d2[0]! + d1[1]! * d2[1]!) / (Math.hypot(d1[0]!, d1[1]!) * Math.hypot(d2[0]!, d2[1]!))).toBeLessThan(0.02);
    expect(f.properties).toMatchObject({ uso: 'casa' });
    expect(edits.at(-1)!.node).toBe(true);
    // Sin escuadrar ni pegar: la esquina queda donde cae el píxel
    const raw = await call(host, 'draw_from_image', { layer: 'parcelas', square_corners: false, snap: false, features: [{ geometry: { type: 'Polygon', coordinates: [[[100, 100], [200, 100], [150, 200], [100, 100]]] } }] });
    const g = store.getFeature('parcelas', (raw.data as { ids: string[] }).ids[0]!)!.geometry as Polygon;
    expect(g.coordinates[0]![0]![0]).toBeCloseTo(0.002, 9);
    expect(raw.data).toMatchObject({ vertices_snapped: 0, squared: false });
    // Una forma irregular (un triángulo) no se puede escuadrar: se crea tal cual y se avisa
    const tri = await call(host, 'draw_from_image', { layer: 'parcelas', snap: false, features: [{ geometry: { type: 'Polygon', coordinates: [[[100, 300], [300, 300], [200, 450], [100, 300]]] } }] });
    expect(tri.data).toMatchObject({ created: 1, squared: true, not_squared: [0] });
    await expect(call(host, 'draw_from_image', { layer: 'parcelas', features: [{ geometry: { type: 'Polygon', coordinates: [[[0, 0], [2000, 0], [0, 100], [0, 0]]] } }] })).rejects.toThrow(/outside/);
    await expect(call(host, 'draw_from_image', { layer: 'parcelas', capture_id: 9999, features: [{ geometry: { type: 'Polygon', coordinates: [ring] } }] })).rejects.toThrow(/not available/);
  });

  it('Gemini y Qwen dan posiciones en su escala 0–1000: el mismo punto cae en el mismo sitio en cualquier escala y orden', async () => {
    expect(imageCoordsFor('gemini-3.8-flash')).toEqual({ units: 'normalized', order: 'yx' });
    expect(imageCoordsFor('google/gemma-4')).toEqual({ units: 'normalized', order: 'yx' });
    expect(imageCoordsFor('qwen3.6-plus')).toEqual({ units: 'normalized', order: 'xy' });
    expect(imageCoordsFor('claude-fable-5-2')).toEqual({ units: 'pixels', order: 'xy' });
    expect(imageCoordsFor(undefined)).toEqual({ units: 'pixels', order: 'xy' });
    const { host, store, calls } = withEditor();
    store.addLayer({ id: 'pozos', name: 'Pozos', source: { format: 'memory', crs: 'EPSG:4326', hasZ: false }, geometryKind: 'Point', fields: [], features: [] });
    const gemini = { host, confirmAbove: 50, model: 'gemini-3.8-pro' };
    const look = await getAssistantTool('look_at_map')!.run({}, gemini);
    expect(calls.find(([n]) => n === 'captureView')![1]).toEqual([{ grid: 'normalized' }]);
    expect(look.data).toMatchObject({ coordinates: { units: '0-1000', order: '[y, x]' } });
    expect((look.data as { coordinates: { how: string } }).coordinates.how).toMatch(/\[y, x\]/);
    // La imagen mide 1000×500: el píxel [500, 250] es [y=500, x=500] en 0–1000 con el orden de Gemini
    const point = async (args: Record<string, unknown>, xy: number[]) => {
      const out = await getAssistantTool('draw_from_image')!.run({ layer: 'pozos', snap: false, ...args, features: [{ geometry: { type: 'Point', coordinates: xy } }] }, gemini);
      return store.getFeature('pozos', (out.data as { ids: string[] }).ids[0]!)!.geometry as Point;
    };
    const ref = await point({ units: 'pixels', order: 'xy' }, [500, 250]);
    expect(ref.coordinates[0]).toBeCloseTo(0.01, 9);
    for (const [args, xy] of [[{}, [500, 500]], [{ units: 'normalized', order: 'xy' }, [500, 500]], [{ units: 'pixels', order: 'yx' }, [250, 500]]] as const) {
      const g = await point(args, [...xy]);
      expect(g.coordinates[0]).toBeCloseTo(ref.coordinates[0]!, 9);
      expect(g.coordinates[1]).toBeCloseTo(ref.coordinates[1]!, 9);
    }
    await expect(point({}, [500, 1200])).rejects.toThrow(/0–1000/);
  });

  it('segment_from_image recorta cada objeto desde sus puntos y crea los polígonos; los que fallan se informan', async () => {
    const { host, store, calls } = withEditor();
    await call(host, 'look_at_map', {});
    const out = await call(host, 'segment_from_image', { layer: 'parcelas', objects: [{ points: [[500, 250]], exclude: [[520, 250]], properties: { uso: 'casa' } }, { points: [[900, 250]] }] });
    expect(out.data).toMatchObject({ created: 1, objects: [{ index: 0, area_m2: 150, squared: true }], failed: [{ index: 1, reason: expect.stringMatching(/objeto/) }] });
    const args = calls.filter(([n]) => n === 'segmentAt')[0]![1] as [Array<{ lngLat: number[]; positive: boolean }>, { square: boolean }];
    expect(args[0][0]!.lngLat[0]).toBeCloseTo(0.01, 9);
    expect(args[0][0]!.positive).toBe(true);
    expect(args[0][1]!.positive).toBe(false);
    expect(args[1].square).toBe(true);
    const f = store.getFeature('parcelas', (out.data as { ids: string[] }).ids[0]!)!;
    expect(f.properties).toMatchObject({ uso: 'casa' });
    await expect(call(host, 'segment_from_image', { layer: 'parcelas', objects: [{ points: [[900, 250]] }] })).rejects.toThrow(/Nothing was cut out/);
    await expect(call(host, 'segment_from_image', { layer: 'parcelas', objects: [{ points: [[5000, 250]] }] })).rejects.toThrow(/outside/);
    await expect(call(host, 'segment_from_image', { layer: 'bloq', objects: [{ points: [[500, 250]] }] })).rejects.toThrow();
  });

  it('sin visión en el modelo no se ofrecen las herramientas de imagen', async () => {
    const { host } = fakeHost();
    const specs: string[][] = [];
    const provider: ChatProvider = {
      id: 'p',
      listModels: async () => [],
      createConversation: (o: { tools: Array<{ name: string }> }) => {
        specs.push(o.tools.map((t) => t.name));
        return { send: async () => ({ text: 'ok', stop: 'end', toolCalls: [] }) } as unknown as Conversation;
      },
    } as unknown as ChatProvider;
    await new AssistantSession(host, { provider, model: 'm', modelInfo: { id: 'm', images: false } } as never).send('hola');
    await new AssistantSession(host, { provider, model: 'm', confirmAbove: 50 }).send('hola');
    expect(specs[0]).not.toContain('look_at_map');
    expect(specs[1]).toContain('draw_from_image');
  });
});

describe('sesión del asistente', () => {
  it('al terminar suma el tiempo y los tokens de todas las llamadas de la petición, y el total de la conversación', async () => {
    const { host } = fakeHost();
    const { provider } = scripted([
      { text: '', stop: 'tool', toolCalls: [{ id: 't1', name: 'get_map_state', args: {} }], usage: { input: 1000, output: 50, cached: 800 } },
      { text: 'Hecho.', stop: 'end', toolCalls: [], usage: { input: 1200, output: 30 } },
      { text: 'Otra.', stop: 'end', toolCalls: [], usage: { input: 300, output: 10 } },
    ]);
    const s = new AssistantSession(host, { provider, model: 'm', confirmAbove: 50 });
    await s.send('hola');
    expect(s.entries.at(-1)).toMatchObject({ kind: 'usage', requests: 2, usage: { input: 2200, output: 80, cached: 800 } });
    expect((s.entries.at(-1) as { ms: number }).ms).toBeGreaterThanOrEqual(0);
    await s.send('otra');
    expect(s.entries.at(-1)).toMatchObject({ kind: 'usage', requests: 1, usage: { input: 300, output: 10 } });
    expect(s.usage).toEqual({ input: 2500, output: 90, cached: 800 });
  });

  it('ejecuta las herramientas y devuelve sus resultados hasta la respuesta final', async () => {
    const { host } = fakeHost();
    const { provider, inputs } = scripted([
      { text: '', stop: 'tool', toolCalls: [{ id: 't1', name: 'select_features', args: { layer: 'parcelas', ids: ['a'] } }, { id: 't2', name: 'nope', args: {} }] },
      { text: 'Hecho.', stop: 'end', toolCalls: [] },
    ]);
    const s = new AssistantSession(host, { provider, model: 'm', confirmAbove: 50 });
    await s.send('selecciona a');
    expect(host.getSelection()).toHaveLength(1);
    expect(inputs[1]).toMatchObject({ kind: 'tool-results', results: [{ id: 't1' }, { id: 't2', isError: true }] });
    expect(s.entries.map((e) => e.kind)).toEqual(['user', 'tool', 'tool', 'assistant', 'usage']);
    // Sin tokens del proveedor: solo el tiempo y las llamadas al modelo
    expect(s.entries.at(-1)).toMatchObject({ kind: 'usage', requests: 2 });
    expect(s.entries.at(-1)).not.toHaveProperty('usage');
    expect(s.entries[1]).toMatchObject({ status: 'done', label: 'Seleccionar' });
    expect(s.busy).toBe(false);
  });

  it('informa de lo que está haciendo: pensar, escribir, preparar, ejecutar (con avance) y confirmar', async () => {
    const { host } = fakeHost();
    const { provider } = scripted([
      { text: 'Voy.', stop: 'tool', toolCalls: [{ id: 'p', name: 'run_process', args: { id: 'buffer', params: { INPUT: 'parcelas', DISTANCE: 5 } } }] },
      { text: '', stop: 'tool', toolCalls: [{ id: 'd', name: 'delete_features', args: { layer: 'parcelas', ids: ['a'] } }] },
      { text: 'Hecho.', stop: 'end', toolCalls: [] },
    ]);
    const s = new AssistantSession(host, { provider, model: 'm', confirmAbove: 50 });
    const phases: string[] = [];
    const progress: number[] = [];
    s.on('changed', () => {
      const a = s.activity;
      const label = a ? `${a.phase}${a.tool ? `:${a.tool}` : ''}` : 'idle';
      if (phases[phases.length - 1] !== label) phases.push(label);
      const tool = s.entries.find((e) => e.kind === 'tool' && e.name === 'run_process');
      if (tool?.kind === 'tool' && tool.progress !== undefined && progress[progress.length - 1] !== tool.progress) progress.push(tool.progress);
      const pending = s.entries.find((e) => e.kind === 'tool' && e.status === 'pending');
      if (pending) setTimeout(() => s.confirm(pending.id, false));
    });
    await s.send('haz cosas');
    expect(phases).toEqual(['idle', 'thinking', 'writing', 'preparing:Ejecutar proceso', 'running:Ejecutar proceso', 'thinking', 'preparing:Borrar entidades', 'running:Borrar entidades', 'confirm:Borrar entidades', 'thinking', 'writing', 'idle']);
    expect(progress).toEqual([0, 0.25, 0.5, 1]);
    expect(s.entries.find((e) => e.kind === 'tool' && e.name === 'run_process')).not.toHaveProperty('progress', 1);
    expect(s.activity).toBeNull();
  });

  it('espera la confirmación del usuario y respeta la negativa', async () => {
    const { host, ids } = fakeHost();
    const { provider, inputs } = scripted([
      { text: '', stop: 'tool', toolCalls: [{ id: 'd', name: 'delete_features', args: { layer: 'parcelas', ids: ['a'] } }] },
      { text: 'Vale.', stop: 'end', toolCalls: [] },
    ]);
    const s = new AssistantSession(host, { provider, model: 'm', confirmAbove: 50 });
    const done = s.send('borra a');
    await vi.waitFor(() => expect(s.entries.some((e) => e.kind === 'tool' && e.status === 'pending')).toBe(true));
    const pending = s.entries.find((e) => e.kind === 'tool')!;
    s.confirm(pending.id, false);
    await done;
    expect(ids('parcelas')).toEqual(['a', 'b', 'c']);
    expect(inputs[1]).toMatchObject({ results: [{ content: 'The user declined this action.' }] });
  });

  it('al detener a mitad, los resultados pendientes van con el siguiente mensaje', async () => {
    const { host } = fakeHost();
    const { provider, inputs } = scripted([
      { text: '', stop: 'tool', toolCalls: [{ id: 'd', name: 'delete_features', args: { layer: 'parcelas', ids: ['a'] } }] },
      { text: 'Bien.', stop: 'end', toolCalls: [] },
    ]);
    const s = new AssistantSession(host, { provider, model: 'm', confirmAbove: 50 });
    const done = s.send('borra a');
    await vi.waitFor(() => expect(s.busy && s.entries.some((e) => e.kind === 'tool' && e.status === 'pending')).toBe(true));
    s.stop();
    await done;
    await s.send('otra cosa');
    expect(inputs[1]).toMatchObject({ kind: 'user', text: 'otra cosa', results: [{ id: 'd', content: 'Cancelled by the user.' }] });
  });

  it('muestra los errores del proveedor y conserva los resultados no enviados', async () => {
    const { host } = fakeHost();
    const { provider, inputs } = scripted([
      { text: '', stop: 'tool', toolCalls: [{ id: 'g', name: 'get_map_state', args: {} }] },
      new ProviderError('HTTP 401: invalid x-api-key', 401),
      { text: 'Ok', stop: 'end', toolCalls: [] },
    ]);
    const s = new AssistantSession(host, { provider, model: 'm', confirmAbove: 50 });
    await s.send('hola');
    const err = s.entries.at(-2)!;
    expect(err.kind).toBe('error');
    expect((err as { text: string }).text).toMatch(/clave/);
    await s.send('repite');
    expect(inputs[2]).toMatchObject({ kind: 'user', results: [{ id: 'g' }] });
  });
});

/** Respuesta SSE a partir de eventos. */
function sse(events: Array<{ event?: string; data: unknown }>, contentType = 'text/event-stream'): Response {
  const body = events.map((e) => `${e.event ? `event: ${e.event}\n` : ''}data: ${typeof e.data === 'string' ? e.data : JSON.stringify(e.data)}\n\n`).join('');
  return new Response(body, { headers: { 'Content-Type': contentType } });
}

describe('proveedores', () => {
  it('compatible con OpenAI: modelos, streaming con llamadas a herramientas e historial', async () => {
    const requests: Array<{ url: string; body: Record<string, unknown> | null; auth: string | null }> = [];
    const responses = [
      new Response(JSON.stringify({ data: [{ id: 'b-model', supported_parameters: ['tools'] }, { id: 'a-model' }] }), { headers: { 'Content-Type': 'application/json' } }),
      sse([
        { data: { choices: [{ delta: { content: 'Mir' } }] } },
        { data: { choices: [{ delta: { content: 'o.', tool_calls: [{ index: 0, id: 'c1', function: { name: 'get_map_', arguments: '{"a"' } }] } }] } },
        { data: { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'state', arguments: ': 1}' } }] }, finish_reason: 'tool_calls' }] } },
        { data: '[DONE]' },
      ]),
      sse([{ data: { choices: [{ delta: { content: 'Listo' }, finish_reason: 'stop' }] } }]),
    ];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      requests.push({ url, body: init?.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : null, auth: new Headers(init?.headers).get('Authorization') });
      return responses.shift()!;
    }) as typeof fetch;
    const p = new OpenAiProvider({ baseUrl: 'https://x.test/v1/', apiKey: 'k', fetch: fetchImpl });
    const models = await p.listModels();
    expect(models).toEqual([{ id: 'a-model' }, { id: 'b-model', tools: true }]);
    expect(requests[0]).toMatchObject({ url: 'https://x.test/v1/models', auth: 'Bearer k' });
    const conv = p.createConversation({ model: 'a-model', system: 'sys', tools: [{ name: 'get_map_state', description: 'd', parameters: { type: 'object', properties: {} } }] });
    let streamed = '';
    const started: string[] = [];
    const t1 = await conv.send({ kind: 'user', text: 'hola' }, { onText: (d) => (streamed += d), onToolCall: (n) => started.push(n) });
    expect(streamed).toBe('Miro.');
    expect(started).toEqual(['get_map_state']);
    expect(t1).toEqual({ text: 'Miro.', stop: 'tool', toolCalls: [{ id: 'c1', name: 'get_map_state', args: { a: 1 } }] });
    const t2 = await conv.send({ kind: 'tool-results', results: [{ id: 'c1', content: '{}' }] });
    expect(t2.stop).toBe('end');
    const msgs = requests[2]!.body!['messages'] as Array<{ role: string; tool_call_id?: string }>;
    expect(msgs.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool']);
    expect(msgs[3]!.tool_call_id).toBe('c1');
    expect(requests[1]!.body!['tools']).toEqual([{ type: 'function', function: { name: 'get_map_state', description: 'd', parameters: { type: 'object', properties: {} } } }]);
  });

  it('compatible con OpenAI: errores HTTP con el mensaje del proveedor', async () => {
    const fetchImpl = (async () => new Response(JSON.stringify({ error: { message: 'Invalid API key' } }), { status: 401 })) as unknown as typeof fetch;
    const conv = new OpenAiProvider({ baseUrl: 'https://x.test/v1', apiKey: 'k', fetch: fetchImpl }).createConversation({ model: 'm', system: '', tools: [] });
    await expect(conv.send({ kind: 'user', text: 'a' })).rejects.toMatchObject({ status: 401, message: 'HTTP 401: Invalid API key' });
  });

  it('Anthropic: herramientas, respaldo en los modelos que lo admiten y resultados de herramientas', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    type Ev = { event?: string; data: unknown };
    const message = (content: unknown[], stop: string): Ev[] => [
      { event: 'message_start', data: { type: 'message_start', message: { id: 'msg', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } } },
      ...content.flatMap((c, index): Ev[] => {
        const block = c as { type: string; text?: string; id?: string; name?: string; input?: unknown };
        return block.type === 'text'
          ? [
              { event: 'content_block_start', data: { type: 'content_block_start', index, content_block: { type: 'text', text: '' } } },
              { event: 'content_block_delta', data: { type: 'content_block_delta', index, delta: { type: 'text_delta', text: block.text } } },
              { event: 'content_block_stop', data: { type: 'content_block_stop', index } },
            ]
          : [
              { event: 'content_block_start', data: { type: 'content_block_start', index, content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} } } },
              { event: 'content_block_delta', data: { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } } },
              { event: 'content_block_stop', data: { type: 'content_block_stop', index } },
            ];
      }),
      { event: 'message_delta', data: { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 5 } } },
      { event: 'message_stop', data: { type: 'message_stop' } },
    ];
    const responses = [
      sse(message([{ type: 'text', text: 'Voy.' }, { type: 'tool_use', id: 'tu1', name: 'get_map_state', input: { x: 1 } }], 'tool_use')),
      sse(message([{ type: 'text', text: 'Fin' }], 'end_turn')),
      sse(message([{ type: 'text', text: 'Hola' }], 'end_turn')),
    ];
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(init!.body as string) as Record<string, unknown>);
      return responses.shift()!;
    }) as typeof fetch;
    const p = new AnthropicProvider({ baseUrl: 'https://api.anthropic.test', apiKey: 'k', fetch: fetchImpl });
    const conv = p.createConversation({ model: 'claude-opus-5-5', system: 'sys', tools: [{ name: 'get_map_state', description: 'd', parameters: { type: 'object', properties: {} } }], modelInfo: { id: 'claude-opus-5-5', maxOutput: 128000 } });
    let streamed = '';
    const started: string[] = [];
    const t1 = await conv.send({ kind: 'user', text: 'hola' }, { onText: (d) => (streamed += d), onToolCall: (n) => started.push(n) });
    expect(streamed).toBe('Voy.');
    expect(started).toEqual(['get_map_state']);
    expect(t1).toEqual({ text: 'Voy.', stop: 'tool', toolCalls: [{ id: 'tu1', name: 'get_map_state', args: { x: 1 } }], usage: { input: 1, output: 5 } });
    expect(bodies[0]).toMatchObject({ model: 'claude-opus-5-5', max_tokens: 32000, system: 'sys', fallbacks: 'default', cache_control: { type: 'ephemeral' } });
    expect(bodies[0]!['tools']).toEqual([{ name: 'get_map_state', description: 'd', input_schema: { type: 'object', properties: {} } }]);
    const t2 = await conv.send({ kind: 'tool-results', results: [{ id: 'tu1', content: '{"ok":true}', isError: true }] });
    expect(t2).toEqual({ text: 'Fin', stop: 'end', toolCalls: [], usage: { input: 1, output: 5 } });
    const msgs = bodies[1]!['messages'] as Array<{ role: string; content: unknown }>;
    expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(msgs[2]!.content).toEqual([{ type: 'tool_result', tool_use_id: 'tu1', content: '{"ok":true}', is_error: true }]);
    // Un modelo sin respaldo no lo pide
    await p.createConversation({ model: 'claude-haiku-4-5', system: 's', tools: [] }).send({ kind: 'user', text: 'x' });
    expect(bodies[2]!['fallbacks']).toBeUndefined();
    expect(bodies[2]!['max_tokens']).toBe(8192);
  });

  it('imágenes en los resultados: en OpenAI, en un mensaje de usuario detrás; solo viaja la última', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const turn = () => sse([{ data: { choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] } }]);
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(init!.body as string) as Record<string, unknown>);
      return turn();
    }) as typeof fetch;
    const conv = new OpenAiProvider({ baseUrl: 'https://x.test/v1', apiKey: 'k', fetch: fetchImpl }).createConversation({ model: 'm', system: 's', tools: [] });
    const img = { data: 'QUJD', mediaType: 'image/jpeg' as const };
    await conv.send({ kind: 'tool-results', results: [{ id: 'c1', content: '{"capture_id":1}', images: [img] }] });
    type Msg = { role: string; content: unknown };
    const first = bodies[0]!['messages'] as Msg[];
    expect(first.map((m) => m.role)).toEqual(['system', 'tool', 'user']);
    expect(first[2]!.content).toEqual([{ type: 'text', text: 'Image(s) returned by the tool call c1.' }, { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,QUJD' } }]);
    await conv.send({ kind: 'tool-results', results: [{ id: 'c2', content: '{}', images: [img] }] });
    const second = bodies[1]!['messages'] as Msg[];
    const withImage = second.filter((m) => Array.isArray(m.content) && (m.content as Array<{ type: string }>).some((c) => c.type === 'image_url'));
    expect(withImage).toHaveLength(1);
    expect(JSON.stringify(second[2]!.content)).toContain('image omitted');
  });

  it('imágenes en los resultados: en Anthropic, dentro del resultado de la herramienta; solo viaja la última', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const end = () =>
      sse([
        { event: 'message_start', data: { type: 'message_start', message: { id: 'msg', type: 'message', role: 'assistant', model: 'm', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } } },
        { event: 'content_block_start', data: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } },
        { event: 'content_block_delta', data: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } } },
        { event: 'content_block_stop', data: { type: 'content_block_stop', index: 0 } },
        { event: 'message_delta', data: { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } } },
        { event: 'message_stop', data: { type: 'message_stop' } },
      ]);
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(init!.body as string) as Record<string, unknown>);
      return end();
    }) as typeof fetch;
    const conv = new AnthropicProvider({ baseUrl: 'https://api.anthropic.test', apiKey: 'k', fetch: fetchImpl }).createConversation({ model: 'claude-haiku-4-5', system: 's', tools: [] });
    const img = { data: 'QUJD', mediaType: 'image/jpeg' as const };
    await conv.send({ kind: 'tool-results', results: [{ id: 'tu1', content: '{"capture_id":1}', images: [img] }] });
    const first = bodies[0]!['messages'] as Array<{ content: unknown }>;
    expect(first[0]!.content).toEqual([{ type: 'tool_result', tool_use_id: 'tu1', content: [{ type: 'text', text: '{"capture_id":1}' }, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'QUJD' } }] }]);
    await conv.send({ kind: 'tool-results', results: [{ id: 'tu2', content: '{}', images: [img] }] });
    const json = JSON.stringify(bodies[1]!['messages']);
    expect(json.match(/"type":"image"/g)).toHaveLength(1);
    expect(json).toContain('image omitted');
  });

  it('Anthropic: no cambia nada anterior a un bloque de razonamiento firmado (la API lo rechazaría)', () => {
    const img = { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'QUJD' } };
    const result = (id: string) => ({ role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: '{}' }, img] }] });
    const messages = [result('a'), { role: 'assistant', content: [{ type: 'thinking', thinking: '…', signature: 'sig' }, { type: 'tool_use', id: 'b', name: 'x', input: {} }] }, result('b'), { role: 'assistant', content: [{ type: 'text', text: 'ok' }] }, result('c')];
    dropAnthropicImages(messages as never);
    const json = messages.map((m) => JSON.stringify(m));
    expect(json[0]).toContain('"type":"image"');
    expect(json[2]).toContain('image omitted');
    expect(json[4]).toContain('image omitted');
  });

  it('OpenCode: actualiza las direcciones antiguas y oculta los modelos que no sirven para el chat', async () => {
    const old = { ...defaultAssistantSettings(), provider: 'opencode', baseUrl: 'https://opencode.ai/zen/go/v1/' };
    expect(upgradeAssistantSettings(old)).toMatchObject({ provider: 'opencode-go', baseUrl: 'https://opencode.ai/inference/go/openai/v1' });
    expect(upgradeAssistantSettings({ ...old, baseUrl: 'https://opencode.ai/zen/v1' })).toMatchObject({ provider: 'opencode', baseUrl: 'https://opencode.ai/inference/openai/v1' });
    const other = { ...defaultAssistantSettings(), provider: 'custom', baseUrl: 'https://x.test/v1' };
    expect(upgradeAssistantSettings(other)).toBe(other);
    const ids = ['glm-5.3', 'kimi-k3', 'big-pickle', 'deepseek-v4.1-flash-free', 'whisper-large-v3', 'gemini-3.8-flash-tts', 'voyage-4', 'gpt-image-2.5-sunburst', 'jev-1.14', 'gemini-decision-1', 'qwen3.6-plus'];
    let url = '';
    const fetchImpl = (async (u: string) => {
      url = u;
      return new Response(JSON.stringify({ data: ids.map((id) => ({ id })) }), { headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    const p = createProvider({ ...defaultAssistantSettings(), provider: 'opencode-go', baseUrl: 'https://opencode.ai/inference/go/openai/v1', apiKey: 'k' }, { fetch: fetchImpl });
    expect((await p.listModels()).map((m) => m.id)).toEqual(['glm-5.3', 'kimi-k3', 'qwen3.6-plus']);
    expect(url).toBe('https://opencode.ai/inference/go/openai/v1/models');
  });

  it('OpenCode Go: cada conversación manda su x-opencode-session (los demás proveedores no)', async () => {
    const sessions: Array<string | null> = [];
    const fetchImpl = (async (_u: string, init?: RequestInit) => {
      sessions.push(new Headers(init?.headers).get('x-opencode-session'));
      return sse([{ data: { choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] } }]);
    }) as typeof fetch;
    const go = createProvider({ ...defaultAssistantSettings(), provider: 'opencode-go', baseUrl: 'https://opencode.ai/inference/go/openai/v1', apiKey: 'k', model: 'glm-5.3' }, { fetch: fetchImpl });
    const a = go.createConversation({ model: 'glm-5.3', system: 's', tools: [] });
    await a.send({ kind: 'user', text: 'hola' });
    await a.send({ kind: 'user', text: 'otra' });
    await go.createConversation({ model: 'glm-5.3', system: 's', tools: [] }).send({ kind: 'user', text: 'hola' });
    expect(sessions[0]).toBeTruthy();
    expect(sessions[1]).toBe(sessions[0]);
    expect(sessions[2]).not.toBe(sessions[0]);
    const other = createProvider({ ...defaultAssistantSettings(), provider: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'k', model: 'm' }, { fetch: fetchImpl });
    await other.createConversation({ model: 'm', system: 's', tools: [] }).send({ kind: 'user', text: 'hola' });
    expect(sessions[3]).toBeNull();
  });

  it('OpenAI: pide los tokens al final del streaming y, si el servidor no admite la opción, repite sin ella', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    let reject = true;
    const fetchImpl = (async (_u: string, init?: RequestInit) => {
      const b = JSON.parse(init!.body as string) as Record<string, unknown>;
      bodies.push(b);
      if (reject && b['stream_options']) return new Response(JSON.stringify({ error: { message: 'Unknown parameter: stream_options' } }), { status: 400 });
      return sse([{ data: { choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] } }, { data: { choices: [], usage: { prompt_tokens: 120, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 100 } } } }]);
    }) as typeof fetch;
    const p = new OpenAiProvider({ baseUrl: 'https://x.test/v1', apiKey: 'k', fetch: fetchImpl });
    reject = false;
    const t = await p.createConversation({ model: 'm', system: 's', tools: [] }).send({ kind: 'user', text: 'hola' });
    expect(bodies[0]).toMatchObject({ stream_options: { include_usage: true } });
    expect(t.usage).toEqual({ input: 120, output: 7, cached: 100 });
    const q = new OpenAiProvider({ baseUrl: 'https://x.test/v1', apiKey: 'k', fetch: fetchImpl });
    reject = true;
    const conv = q.createConversation({ model: 'm', system: 's', tools: [] });
    expect((await conv.send({ kind: 'user', text: 'hola' })).text).toBe('ok');
    expect(bodies.slice(1).map((b) => 'stream_options' in b)).toEqual([true, false]);
    await conv.send({ kind: 'user', text: 'otra' });
    expect('stream_options' in bodies.at(-1)!).toBe(false);
  });

  it('usa el proxy solo si la petición directa no llega', async () => {
    const urls: string[] = [];
    const base = (async (url: string) => {
      urls.push(url);
      if (url.startsWith('https://api.')) throw new TypeError('Failed to fetch');
      return new Response('ok');
    }) as typeof fetch;
    const f = providerFetch('https://proxy.test/', base);
    expect(await (await f('https://api.x.test/v1/models')).text()).toBe('ok');
    expect(urls).toEqual(['https://api.x.test/v1/models', 'https://proxy.test/?url=https%3A%2F%2Fapi.x.test%2Fv1%2Fmodels']);
    await expect(providerFetch(null, base)('https://api.x.test/a')).rejects.toMatchObject({ network: true, message: expect.stringContaining('api.x.test') });
  });

  it('configuración: proveedor elegido y si está completa', () => {
    const s = defaultAssistantSettings();
    expect(isAssistantConfigured(s)).toBe(false);
    expect(isAssistantConfigured({ ...s, apiKey: 'k', model: 'claude-opus-5-5' })).toBe(true);
    expect(isAssistantConfigured({ ...s, provider: 'ollama', baseUrl: 'http://localhost:11434/v1', model: 'llama' })).toBe(true);
    expect(createProvider({ ...s, apiKey: 'k' })).toBeInstanceOf(AnthropicProvider);
    expect(createProvider({ ...s, provider: 'openrouter' })).toBeInstanceOf(OpenAiProvider);
  });
});

describe('herramientas del asistente: terreno («Subir a cota»)', () => {
  function withTerrain() {
    const f = fakeHost();
    f.store.addLayer({ id: 'edif', name: 'Edificaciones', source: { format: 'memory', crs: 'EPSG:4326', hasZ: true }, fields: [{ name: 'tipo', type: 'string' }], features: [{ geometry: { type: 'Point', coordinates: [0, 40, 5] }, properties: { tipo: 'explanada' } }, { geometry: { type: 'Point', coordinates: [0, 40, 9] }, properties: { tipo: 'edificio' } }] });
    let list: TerrainConfig[] = [];
    const editor = {
      getTerrainConfigs: () => list,
      getTerrainConfig: (n: string) => list.find((c) => c.name.toLowerCase() === n.toLowerCase()),
      saveTerrainConfig: (c: TerrainConfig, prev?: string) => {
        const drop = [c.name, prev ?? ''].map((x) => x.toLowerCase());
        list = [...list.filter((x) => !drop.includes(x.name.toLowerCase())), c];
        return c;
      },
      deleteTerrainConfig: (n: string) => {
        const before = list.length;
        list = list.filter((c) => c.name !== n);
        return list.length < before;
      },
      countWhere: (layer: string, where: string) => {
        const info = findLayerByName(f.store.getLayers(), layer)!;
        try {
          return { matched: matchWhere(f.store, info, where).length, total: f.store.getFeatures(info.id).length, layer: info };
        } catch (e) {
          return { error: (e as Error).message, layer: info };
        }
      },
    };
    f.host.editor = editor as unknown as AssistantEditor;
    return { ...f, configs: () => list };
  }

  it('prueba condiciones y guarda, lista y borra configuraciones', async () => {
    const { host, configs } = withTerrain();
    expect((await call(host, 'test_where', { layer: 'edificaciones', where: "tipo = 'explanada'" })).data).toEqual({ layer: 'Edificaciones', matched: 1, total: 2 });
    await expect(call(host, 'test_where', { layer: 'Edificaciones', where: 'nada = 1' })).rejects.toThrow(/nada/);
    await expect(call(host, 'save_terrain_config', { name: 'Base', rows: [{ layer: 'Parcelas' }] })).rejects.toThrow(/2D/);
    await expect(call(host, 'save_terrain_config', { name: 'Base', rows: [{ layer: 'Edificaciones', where: 'tipo =' }] })).rejects.toThrow(/Row 1/);
    await call(host, 'save_terrain_config', { name: 'Base', rows: [{ layer: 'edificaciones', where: "tipo = 'explanada'" }], fallback: 'ign5', max_edge_m: 50 });
    expect(configs()).toEqual([{ name: 'Base', rows: [{ layer: 'Edificaciones', where: "tipo = 'explanada'", breaklines: true }], maxEdge: 50, fallback: 'ign5' }]);
    // Sustituir pide confirmación; borrar, siempre
    expect(getAssistantTool('save_terrain_config')!.confirm!({ name: 'base' }, ctxOf(host))).toMatch(/Base|base/);
    expect(getAssistantTool('delete_terrain_config')!.confirm!({ name: 'Base' }, ctxOf(host))).toMatch(/Base/);
    expect((await call(host, 'list_terrain_configs', {})).data).toEqual({ configs: [{ name: 'Base', rows: configs()[0]!.rows, max_edge_m: 50, fallback: 'ign5' }] });
    await call(host, 'delete_terrain_config', { name: 'Base' });
    expect(configs()).toEqual([]);
  });

  it('run_process pasa las filas de terreno resueltas', async () => {
    const { host, processes } = withTerrain();
    await call(host, 'run_process', { id: 'setzfromsurface', params: JSON.stringify({ TARGET: 'selection', SURFACE: 'rows', ROWS: [{ layer: 'edificaciones', breaklines: false }] }) });
    expect(processes[0]!.values['ROWS']).toEqual([{ layer: 'Edificaciones', breaklines: false }]);
  });
});
