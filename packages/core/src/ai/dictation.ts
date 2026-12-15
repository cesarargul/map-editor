import { createStore, del, entries, set, type UseStore } from 'idb-keyval';
import { getLocale, LOCALE_NAMES } from '../i18n.js';
import type { CoreKey } from '../messages/index.js';
import { coerceValue } from '../table.js';
import type { EditorFeature, FieldDef, FieldType } from '../types.js';
import { createProvider, getPreset, isAssistantConfigured } from './providers.js';
import { ProviderError, type AssistantSettings, type DictationMode, type JsonSchema, type ModelInfo } from './types.js';

/**
 * Dictado de atributos: el usuario describe de palabra la entidad («poste de madera, estado
 * regular, unos ocho metros») y el modelo rellena los campos de la capa. La voz llega al modelo por
 * uno de tres caminos (ver `DictationMode`); los dos que graban audio pueden esperar en una cola si
 * no hay conexión.
 */

export type DictationMethod = 'browser' | 'transcribe' | 'audio';

/** Lo que permite el navegador. */
export interface DictationEnv {
  /** Reconocimiento de voz (`SpeechRecognition`). */
  speechRecognition: boolean;
  /** Grabación (`MediaRecorder` y `getUserMedia`). */
  recording: boolean;
}

/** Camino elegido, o por qué el micrófono queda deshabilitado (`reason`). */
export interface DictationPlan {
  method: DictationMethod | null;
  reason?: CoreKey;
}

/** Entorno del navegador actual. */
export function detectDictationEnv(): DictationEnv {
  const w = typeof window !== 'undefined' ? (window as unknown as Record<string, unknown>) : {};
  return {
    speechRecognition: typeof w['SpeechRecognition'] === 'function' || typeof w['webkitSpeechRecognition'] === 'function',
    recording: typeof w['MediaRecorder'] === 'function' && typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia,
  };
}

/** El modelo entiende audio: lo que diga el proveedor o, si no lo dice, por su nombre. */
export function modelHearsAudio(model: string, info?: ModelInfo): boolean {
  if (info && info.id === model && info.audio !== undefined) return info.audio;
  return /gemini|voxtral|-audio/i.test(model) && !/transcribe|tts|embed|image/i.test(model);
}

/** Modelo de transcripción: el elegido o el predefinido del proveedor. */
export const transcribeModelFor = (s: AssistantSettings): string => s.transcribeModel?.trim() || getPreset(s.provider).transcribeModel || '';

/** Qué camino usará el micrófono con esta configuración (o por qué no hay micrófono). */
export function planDictation(s: AssistantSettings, env: DictationEnv, info?: ModelInfo): DictationPlan {
  if (!isAssistantConfigured(s)) return { method: null, reason: 'core.dictation.off.noAi' };
  const mode: DictationMode = s.dictation ?? 'auto';
  if (mode === 'off') return { method: null, reason: 'core.dictation.off.user' };
  const openai = getPreset(s.provider).kind === 'openai';
  const can: Record<DictationMethod, boolean> = {
    audio: openai && env.recording && modelHearsAudio(s.model, info),
    transcribe: openai && env.recording && !!transcribeModelFor(s),
    browser: env.speechRecognition,
  };
  if (mode !== 'auto') return can[mode] ? { method: mode } : { method: null, reason: `core.dictation.off.${mode}` };
  const method = (['audio', 'transcribe', 'browser'] as const).find((m) => can[m]);
  return method ? { method } : { method: null, reason: 'core.dictation.off.none' };
}

/** Lo que hay que rellenar: los campos de la capa, sus valores actuales y valores de ejemplo. */
export interface DictationTarget {
  fields: FieldDef[];
  current: Record<string, unknown>;
  /** Valores que ya tiene la capa en los campos de texto (para escribirlos igual). */
  examples?: Record<string, string[]>;
}

/** Valores de texto más frecuentes de cada campo (como mucho `max`, cortos), para que el modelo los repita igual. */
export function fieldExamples(features: ReadonlyArray<Pick<EditorFeature, 'properties'>>, fields: FieldDef[], max = 15): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const f of fields) {
    if (f.type !== 'string') continue;
    const counts = new Map<string, number>();
    for (const feat of features) {
      const v = feat.properties[f.name];
      if (typeof v !== 'string') continue;
      const s = v.trim();
      if (s && s.length <= 40) counts.set(s, (counts.get(s) ?? 0) + 1);
    }
    // Un texto que no se repite suele ser una observación libre, no un valor de lista
    const values = [...counts].filter(([, n]) => n > 1 || counts.size <= max).sort((a, b) => b[1] - a[1]);
    if (values.length) out[f.name] = values.slice(0, max).map(([v]) => v);
  }
  return out;
}

const JSON_TYPE: Record<FieldType, JsonSchema['type']> = { string: 'string', integer: 'integer', number: 'number', boolean: 'boolean', date: 'string' };

const FILL_TOOL = 'fill_attributes';

function fillTool(target: DictationTarget, withHeard: boolean) {
  const properties: Record<string, JsonSchema> = {};
  for (const f of target.fields) {
    const ex = target.examples?.[f.name];
    const desc = [f.type === 'date' ? 'Date as YYYY-MM-DD.' : '', ex?.length ? `Existing values: ${ex.map((v) => JSON.stringify(v)).join(', ')}.` : ''].filter(Boolean).join(' ');
    properties[f.name] = { type: JSON_TYPE[f.type], ...(desc ? { description: desc } : {}) };
  }
  return {
    name: FILL_TOOL,
    description: 'Sets the attribute values that the dictation gives. Include only the fields with a value in the dictation.',
    parameters: {
      type: 'object' as const,
      properties: {
        values: { type: 'object' as const, properties },
        ...(withHeard ? { heard: { type: 'string' as const, description: 'Transcription of what was said.' } } : {}),
      },
      required: withHeard ? ['values', 'heard'] : ['values'],
    },
  };
}

function systemPrompt(locale: string): string {
  const today = new Date().toISOString().slice(0, 10);
  return [
    'You fill in the attribute form of a feature in a GIS editor from what a field worker dictated.',
    `Call ${FILL_TOOL} once. Put in "values" only the fields the dictation gives a value for; leave the others out and never invent values.`,
    '- Field names may be abbreviated or in another language: match them by meaning.',
    '- Numbers as digits (convert spoken numbers, "ocho metros" → 8). Booleans as true/false.',
    '- For text fields, reuse the spelling of an existing value when it means the same; otherwise write it briefly.',
    '- Free remarks (damage, notes) go to a comments-like field if there is one, in the language spoken.',
    `- Dates as YYYY-MM-DD (today is ${today}).`,
    `- The user's interface language is ${LOCALE_NAMES[locale] ?? locale}.`,
  ].join('\n');
}

export interface DictationResult {
  /** Valores ya convertidos al tipo de cada campo (solo los que cambian). */
  values: Record<string, unknown>;
  /** Lo que se entendió (texto reconocido o transcrito). */
  heard: string;
}

/** Contexto de una petición de dictado. */
export interface DictationContext {
  proxy?: string | null;
  fetch?: typeof fetch;
  modelInfo?: ModelInfo;
  signal?: AbortSignal;
  locale?: string;
}

/**
 * Rellena los campos a partir de lo dictado: el texto (reconocimiento del navegador) o la grabación
 * (transcrita por el proveedor, o enviada al modelo si la entiende).
 */
export async function runDictation(s: AssistantSettings, method: DictationMethod, input: { text: string } | { audio: Blob }, target: DictationTarget, ctx: DictationContext = {}): Promise<DictationResult> {
  const locale = ctx.locale ?? getLocale();
  const provider = createProvider(s, { proxy: ctx.proxy ?? null, ...(ctx.fetch ? { fetch: ctx.fetch } : {}) });
  let text = 'text' in input ? input.text : '';
  let audio: { data: string; format: 'wav' } | undefined;
  if ('audio' in input) {
    if (method === 'transcribe') {
      if (!provider.transcribe) throw new ProviderError('No transcription');
      text = await provider.transcribe(input.audio, { model: transcribeModelFor(s), language: locale.slice(0, 2), ...(ctx.signal ? { signal: ctx.signal } : {}) });
    } else audio = { data: await audioToWav(input.audio), format: 'wav' };
  }
  if (!audio && !text.trim()) return { values: {}, heard: '' };
  const conv = provider.createConversation({
    model: s.model,
    system: systemPrompt(locale),
    tools: [fillTool(target, !!audio)],
    forceTool: FILL_TOOL,
    ...(ctx.modelInfo && ctx.modelInfo.id === s.model ? { modelInfo: ctx.modelInfo } : {}),
  });
  const current = Object.fromEntries(target.fields.map((f) => [f.name, target.current[f.name] ?? null]));
  const prompt = [`Fields (name: type): ${target.fields.map((f) => `${f.name}: ${f.type}`).join(', ')}.`, `Current values: ${JSON.stringify(current)}.`, audio ? 'The dictation is in the attached audio.' : `Dictation: «${text.trim()}»`].join('\n');
  const turn = await conv.send({ kind: 'user', text: prompt, ...(audio ? { audio } : {}) }, ctx.signal ? { signal: ctx.signal } : {});
  const call = turn.toolCalls.find((c) => c.name === FILL_TOOL);
  let raw: unknown = call?.args;
  // Sin llamada (algunos modelos locales), el JSON puede venir en el texto
  if (!raw) {
    const m = /\{[\s\S]*\}/.exec(turn.text);
    try {
      raw = m ? JSON.parse(m[0]) : null;
    } catch {
      raw = null;
    }
  }
  const obj = (raw ?? {}) as { values?: Record<string, unknown>; heard?: unknown };
  const given = obj.values && typeof obj.values === 'object' ? obj.values : {};
  return { values: dictatedValues(target, given), heard: audio ? (typeof obj.heard === 'string' ? obj.heard.trim() : '') : text.trim() };
}

/**
 * Pasa una grabación a texto (para escribir en el chat del asistente): con el modelo de transcripción
 * del proveedor o, si el modelo entiende audio, pidiéndole la transcripción literal.
 */
export async function transcribeSpeech(s: AssistantSettings, method: 'transcribe' | 'audio', audio: Blob, ctx: DictationContext = {}): Promise<string> {
  const locale = ctx.locale ?? getLocale();
  const provider = createProvider(s, { proxy: ctx.proxy ?? null, ...(ctx.fetch ? { fetch: ctx.fetch } : {}) });
  if (method === 'transcribe') {
    if (!provider.transcribe) throw new ProviderError('No transcription');
    return (await provider.transcribe(audio, { model: transcribeModelFor(s), language: locale.slice(0, 2), ...(ctx.signal ? { signal: ctx.signal } : {}) })).trim();
  }
  const conv = provider.createConversation({
    model: s.model,
    system: 'Transcribe the attached audio word for word, in the language spoken. Reply with the transcription only: no quotes, notes or answers to what is said.',
    tools: [],
    ...(ctx.modelInfo && ctx.modelInfo.id === s.model ? { modelInfo: ctx.modelInfo } : {}),
  });
  const turn = await conv.send({ kind: 'user', text: 'Transcribe this audio.', audio: { data: await audioToWav(audio), format: 'wav' } }, ctx.signal ? { signal: ctx.signal } : {});
  return turn.text.trim();
}

/** Los valores dictados en el tipo de cada campo; se descartan los campos desconocidos, los vacíos y los que no cambian. */
export function dictatedValues(target: DictationTarget, given: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of target.fields) {
    if (!(f.name in given)) continue;
    let v = coerceValue(given[f.name], f.type);
    if (f.type === 'date' && typeof v === 'string') v = /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null;
    if (typeof v === 'string') v = v.trim() || null;
    if (v === null || v === target.current[f.name]) continue;
    out[f.name] = v;
  }
  return out;
}

/**
 * Convierte una grabación (WebM, MP4…) a WAV mono de 16 kHz en base64, el formato que aceptan los
 * modelos que oyen. Solo en el navegador.
 */
export async function audioToWav(blob: Blob): Promise<string> {
  const Ctx = (globalThis as unknown as { OfflineAudioContext?: typeof OfflineAudioContext }).OfflineAudioContext;
  if (!Ctx) throw new ProviderError('No audio support');
  const rate = 16000;
  const decoded = await new Ctx(1, 1, rate).decodeAudioData(await blob.arrayBuffer());
  const frames = Math.max(1, Math.ceil(decoded.duration * rate));
  const ctx = new Ctx(1, frames, rate);
  const src = ctx.createBufferSource();
  src.buffer = decoded;
  src.connect(ctx.destination);
  src.start();
  const pcm = (await ctx.startRendering()).getChannelData(0);
  const buf = new DataView(new ArrayBuffer(44 + pcm.length * 2));
  const str = (o: number, s: string) => [...s].forEach((c, i) => buf.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  buf.setUint32(4, 36 + pcm.length * 2, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  buf.setUint32(16, 16, true);
  buf.setUint16(20, 1, true);
  buf.setUint16(22, 1, true);
  buf.setUint32(24, rate, true);
  buf.setUint32(28, rate * 2, true);
  buf.setUint16(32, 2, true);
  buf.setUint16(34, 16, true);
  str(36, 'data');
  buf.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) buf.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i]!)) * 0x7fff, true);
  const bytes = new Uint8Array(buf.buffer);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

// --- Cola sin conexión -------------------------------------------------------------------------------

/** Grabación que espera conexión para procesarse. */
export interface PendingDictation {
  id: string;
  layerId: string;
  featureId: string;
  audio: Blob;
  /** Camino con el que se grabó (`transcribe` o `audio`). */
  method: DictationMethod;
  created: number;
}

export interface DictationQueue {
  list(): Promise<PendingDictation[]>;
  put(d: PendingDictation): Promise<void>;
  delete(id: string): Promise<void>;
}

/** Cola en IndexedDB, separada por la clave de la sesión (como las fotos). */
export class IndexedDbDictationQueue implements DictationQueue {
  private store: UseStore | null = null;
  constructor(private readonly namespace = 'default') {}

  private db(): UseStore {
    this.store ??= createStore('map-editor-dictations', 'pending');
    return this.store;
  }

  async list(): Promise<PendingDictation[]> {
    const prefix = `${this.namespace}/`;
    try {
      return (await entries<string, PendingDictation>(this.db()))
        .filter(([k]) => String(k).startsWith(prefix))
        .map(([, v]) => v)
        .sort((a, b) => a.created - b.created);
    } catch {
      return [];
    }
  }

  async put(d: PendingDictation): Promise<void> {
    await set(`${this.namespace}/${d.id}`, d, this.db());
  }

  async delete(id: string): Promise<void> {
    await del(`${this.namespace}/${id}`, this.db());
  }
}

export class MemoryDictationQueue implements DictationQueue {
  private data = new Map<string, PendingDictation>();
  async list() {
    return [...this.data.values()].sort((a, b) => a.created - b.created);
  }
  async put(d: PendingDictation) {
    this.data.set(d.id, d);
  }
  async delete(id: string) {
    this.data.delete(id);
  }
}
