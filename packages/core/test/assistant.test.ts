import type { Polygon } from 'geojson';
import { AssistantSession, assistantSystemPrompt } from '../src/ai/session.js';
import { ASSISTANT_TOOLS, getAssistantTool, ToolError, type AssistantHost, type ToolContext } from '../src/ai/tools.js';
import { providerFetch } from '../src/ai/fetch.js';
import { OpenAiProvider } from '../src/ai/openai.js';
import { AnthropicProvider } from '../src/ai/anthropic.js';
import { createProvider, isAssistantConfigured, defaultAssistantSettings } from '../src/ai/providers.js';
import { ProviderError, type AssistantTurn, type ChatProvider, type Conversation, type TurnInput } from '../src/ai/types.js';
import { ALGORITHMS } from '../src/processing/algorithms.js';
import { FeatureStore } from '../src/store/store.js';
import { hasMessage } from '../src/i18n.js';
import type { FeatureRef } from '../src/types.js';
import '../src/messages/index.js';

const sq = (x: number, y: number, s: number): Polygon => ({ type: 'Polygon', coordinates: [[[x, y], [x + s, y], [x + s, y + s], [x, y + s], [x, y]]] });

/** Editor falso: un `FeatureStore` y la selección; los procesos se registran sin ejecutarse. */
function fakeHost() {
  const store = new FeatureStore();
  let selection: FeatureRef[] = [];
  let active: string | null = null;
  const processes: Array<{ id: string; values: Record<string, unknown> }> = [];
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
      store.transact(ops.label, (tx) => ops.remove?.forEach((r) => tx.delete(r.layerId, r.featureId)));
      return [];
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
  return { host, store, processes, ids };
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

describe('sesión del asistente', () => {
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
    expect(s.entries.map((e) => e.kind)).toEqual(['user', 'tool', 'tool', 'assistant']);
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
    const err = s.entries.at(-1)!;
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
    expect(t1).toEqual({ text: 'Voy.', stop: 'tool', toolCalls: [{ id: 'tu1', name: 'get_map_state', args: { x: 1 } }] });
    expect(bodies[0]).toMatchObject({ model: 'claude-opus-5-5', max_tokens: 32000, system: 'sys', fallbacks: 'default', cache_control: { type: 'ephemeral' } });
    expect(bodies[0]!['tools']).toEqual([{ name: 'get_map_state', description: 'd', input_schema: { type: 'object', properties: {} } }]);
    const t2 = await conv.send({ kind: 'tool-results', results: [{ id: 'tu1', content: '{"ok":true}', isError: true }] });
    expect(t2).toEqual({ text: 'Fin', stop: 'end', toolCalls: [] });
    const msgs = bodies[1]!['messages'] as Array<{ role: string; content: unknown }>;
    expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(msgs[2]!.content).toEqual([{ type: 'tool_result', tool_use_id: 'tu1', content: '{"ok":true}', is_error: true }]);
    // Un modelo sin respaldo no lo pide
    await p.createConversation({ model: 'claude-haiku-4-5', system: 's', tools: [] }).send({ kind: 'user', text: 'x' });
    expect(bodies[2]!['fallbacks']).toBeUndefined();
    expect(bodies[2]!['max_tokens']).toBe(8192);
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
