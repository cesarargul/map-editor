import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { setLocale } from '../src/i18n.js';
import { dictatedValues, fieldExamples, IndexedDbDictationQueue, MemoryDictationQueue, modelHearsAudio, planDictation, runDictation, transcribeSpeech, type DictationTarget } from '../src/ai/dictation.js';
import { AnthropicProvider } from '../src/ai/anthropic.js';
import { OpenAiProvider } from '../src/ai/openai.js';
import type { AssistantSettings } from '../src/ai/types.js';

setLocale('es');

const settings = (patch: Partial<AssistantSettings> = {}): AssistantSettings => ({ provider: 'custom', baseUrl: 'https://ai.test/v1', apiKey: 'k', model: 'modelo', confirmAbove: 50, ...patch });
const both = { speechRecognition: true, recording: true };

const target: DictationTarget = {
  fields: [
    { name: 'tipo', type: 'string' },
    { name: 'altura', type: 'integer' },
    { name: 'estado', type: 'string' },
    { name: 'revisado', type: 'boolean' },
    { name: 'fecha', type: 'date' },
  ],
  current: { tipo: 'poste', altura: null, estado: null, revisado: null, fecha: null },
  examples: { estado: ['bueno', 'regular', 'malo'] },
};

/** Respuesta SSE de chat compatible con OpenAI con una llamada a herramienta. */
function sseToolCall(name: string, args: unknown): Response {
  const chunks = [
    { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name, arguments: JSON.stringify(args) } }] } }] },
    { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
  ];
  return new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
}

describe('dictado de atributos', () => {
  it('elige el camino según la configuración, el navegador y el modelo', () => {
    expect(planDictation(settings({ model: '' }), both)).toEqual({ method: null, reason: 'core.dictation.off.noAi' });
    expect(planDictation(settings({ dictation: 'off' }), both).reason).toBe('core.dictation.off.user');
    // Automático: audio al modelo, luego transcripción, luego el navegador
    expect(planDictation(settings({ model: 'gemini-2.5-flash' }), both).method).toBe('audio');
    expect(planDictation(settings({ provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-5' }), both).method).toBe('transcribe');
    expect(planDictation(settings(), both).method).toBe('browser');
    expect(planDictation(settings(), { speechRecognition: false, recording: true })).toEqual({ method: null, reason: 'core.dictation.off.none' });
    expect(planDictation(settings({ transcribeModel: 'whisper-large-v3' }), { speechRecognition: false, recording: true }).method).toBe('transcribe');
    // Anthropic: ni audio ni transcripción
    expect(planDictation(settings({ provider: 'anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude-opus-5-5' }), { speechRecognition: false, recording: true }).reason).toBe('core.dictation.off.none');
    expect(planDictation(settings({ provider: 'anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude-opus-5-5', dictation: 'transcribe' }), both).reason).toBe('core.dictation.off.transcribe');
    expect(planDictation(settings({ dictation: 'browser' }), { speechRecognition: false, recording: true }).reason).toBe('core.dictation.off.browser');
    expect(planDictation(settings({ dictation: 'audio' }), both).reason).toBe('core.dictation.off.audio');
    // Lo que diga el proveedor manda sobre el nombre
    expect(modelHearsAudio('gemini-x', { id: 'gemini-x', audio: false })).toBe(false);
    expect(modelHearsAudio('raro', { id: 'raro', audio: true })).toBe(true);
    expect(modelHearsAudio('gpt-4o-mini-transcribe')).toBe(false);
  });

  it('valores de ejemplo: los repetidos de los campos de texto, por frecuencia', () => {
    const feats = ['bueno', 'malo', 'bueno', 'regular', 'malo', 'bueno'].map((estado, i) => ({ properties: { estado, nota: `observación ${i}`, n: i } }));
    const ex = fieldExamples(feats, [{ name: 'estado', type: 'string' }, { name: 'nota', type: 'string' }, { name: 'n', type: 'integer' }], 2);
    expect(ex).toEqual({ estado: ['bueno', 'malo'] });
  });

  it('convierte los valores al tipo del campo y descarta los desconocidos, vacíos o sin cambios', () => {
    expect(dictatedValues(target, { tipo: 'poste', altura: '8,4', estado: ' regular ', revisado: 'sí', fecha: '2026-12-15T10:00', color: 'rojo', nota: '' })).toEqual({ altura: 8, estado: 'regular', revisado: true, fecha: '2026-12-15' });
    expect(dictatedValues(target, { fecha: 'mañana', estado: '' })).toEqual({});
  });

  it('texto del navegador: obliga al modelo a llamar a la herramienta con los campos de la capa', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const fetchImpl = (async (_u: string, init?: RequestInit) => {
      bodies.push(JSON.parse(init!.body as string) as Record<string, unknown>);
      return sseToolCall('fill_attributes', { values: { altura: 8, estado: 'regular', inventado: 1 } });
    }) as unknown as typeof fetch;
    const out = await runDictation(settings(), 'browser', { text: 'poste de madera, estado regular, ocho metros' }, target, { fetch: fetchImpl });
    expect(out).toEqual({ values: { altura: 8, estado: 'regular' }, heard: 'poste de madera, estado regular, ocho metros' });
    const body = bodies[0]!;
    expect(body['tool_choice']).toEqual({ type: 'function', function: { name: 'fill_attributes' } });
    const tool = (body['tools'] as Array<{ function: { parameters: { properties: { values: { properties: Record<string, { type: string; description?: string }> } } } } }>)[0]!;
    expect(Object.keys(tool.function.parameters.properties.values.properties)).toEqual(['tipo', 'altura', 'estado', 'revisado', 'fecha']);
    expect(tool.function.parameters.properties.values.properties['altura']!.type).toBe('integer');
    expect(tool.function.parameters.properties.values.properties['estado']!.description).toContain('"regular"');
    const user = (body['messages'] as Array<{ role: string; content: string }>).find((m) => m.role === 'user')!;
    expect(user.content).toContain('«poste de madera, estado regular, ocho metros»');
    // Sin texto no se pregunta al modelo
    expect(await runDictation(settings(), 'browser', { text: '  ' }, target, { fetch: fetchImpl })).toEqual({ values: {}, heard: '' });
    expect(bodies).toHaveLength(1);
  });

  it('transcripción del proveedor: la grabación va a /audio/transcriptions y el texto al modelo', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (url.endsWith('/audio/transcriptions')) return new Response(JSON.stringify({ text: 'estado malo' }), { headers: { 'Content-Type': 'application/json' } });
      return sseToolCall('fill_attributes', { values: { estado: 'malo' } });
    }) as unknown as typeof fetch;
    const s = settings({ provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-5' });
    const out = await runDictation(s, 'transcribe', { audio: new Blob(['x'], { type: 'audio/webm' }) }, target, { fetch: fetchImpl, locale: 'es' });
    expect(out).toEqual({ values: { estado: 'malo' }, heard: 'estado malo' });
    expect(calls[0]!.url).toBe('https://api.openai.com/v1/audio/transcriptions');
    const form = calls[0]!.init.body as FormData;
    expect(form.get('model')).toBe('gpt-4o-mini-transcribe');
    expect(form.get('language')).toBe('es');
    expect((form.get('file') as File).name).toBe('dictado.webm');
    expect(new Headers(calls[0]!.init.headers).get('Content-Type')).toBeNull();
    expect(calls[1]!.url).toBe('https://api.openai.com/v1/chat/completions');
  });

  it('chat del asistente: la grabación se transcribe y no se llama al modelo', async () => {
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => {
      urls.push(url);
      return new Response(JSON.stringify({ text: '  selecciona las parcelas grandes ' }), { headers: { 'Content-Type': 'application/json' } });
    }) as unknown as typeof fetch;
    const s = settings({ transcribeModel: 'whisper-1' });
    expect(await transcribeSpeech(s, 'transcribe', new Blob(['x'], { type: 'audio/webm' }), { fetch: fetchImpl, locale: 'es' })).toBe('selecciona las parcelas grandes');
    expect(urls).toEqual(['https://ai.test/v1/audio/transcriptions']);
  });

  it('audio al modelo: la grabación va como input_audio junto al texto', async () => {
    let body: Record<string, unknown> = {};
    const fetchImpl = (async (_u: string, init?: RequestInit) => ((body = JSON.parse(init!.body as string) as Record<string, unknown>), sseToolCall('t', {}))) as unknown as typeof fetch;
    const conv = new OpenAiProvider({ baseUrl: 'https://x.test/v1', apiKey: 'k', fetch: fetchImpl }).createConversation({ model: 'gemini', system: '', tools: [] });
    await conv.send({ kind: 'user', text: 'hola', audio: { data: 'UklGRg==', format: 'wav' } });
    const user = (body['messages'] as Array<{ role: string; content: unknown }>)[1]!;
    expect(user.content).toEqual([{ type: 'text', text: 'hola' }, { type: 'input_audio', input_audio: { data: 'UklGRg==', format: 'wav' } }]);
  });

  it('Anthropic: herramienta obligatoria y sin audio', async () => {
    let body: Record<string, unknown> = {};
    const events = [
      { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'claude-haiku-4-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 't', name: 'fill_attributes', input: {} } },
      { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"values":{"estado":"bueno"}}' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 3 } },
      { type: 'message_stop' },
    ];
    const fetchImpl = (async (_u: string, init?: RequestInit) => {
      body = JSON.parse(init!.body as string) as Record<string, unknown>;
      return new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'Content-Type': 'text/event-stream' } });
    }) as unknown as typeof fetch;
    const s = settings({ provider: 'anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude-haiku-4-5' });
    const out = await runDictation(s, 'browser', { text: 'en buen estado' }, target, { fetch: fetchImpl });
    expect(out.values).toEqual({ estado: 'bueno' });
    expect(body['tool_choice']).toEqual({ type: 'tool', name: 'fill_attributes' });
    const conv = new AnthropicProvider({ baseUrl: 'https://api.anthropic.com', apiKey: 'k', fetch: fetchImpl }).createConversation({ model: 'm', system: '', tools: [] });
    await expect(conv.send({ kind: 'user', text: 'x', audio: { data: '', format: 'wav' } })).rejects.toThrow('Este proveedor no admite audio.');
  });

  it('cola sin conexión: en memoria y en IndexedDB, separada por sesión y en orden', async () => {
    for (const [a, b] of [
      [new MemoryDictationQueue(), null],
      [new IndexedDbDictationQueue('s1'), new IndexedDbDictationQueue('s2')],
    ] as const) {
      await a.put({ id: '2', layerId: 'l', featureId: 'f2', audio: new Blob(['b']), method: 'transcribe', created: 2 });
      await a.put({ id: '1', layerId: 'l', featureId: 'f1', audio: new Blob(['a']), method: 'audio', created: 1 });
      expect((await a.list()).map((d) => d.id)).toEqual(['1', '2']);
      if (b) expect(await b.list()).toEqual([]);
      await a.delete('1');
      expect((await a.list()).map((d) => d.featureId)).toEqual(['f2']);
    }
  });
});
