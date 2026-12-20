import { getLocale, LOCALE_NAMES } from '../i18n.js';
import { tr, type CoreKey } from '../messages/index.js';
import type { TokenUsage } from './types.js';
import { hasMessage } from '../i18n.js';
import { Emitter } from '../util/emitter.js';
import { CadError } from '../edit/cad.js';
import { ASSISTANT_TOOLS, getAssistantTool, ToolError, type AssistantHost, type ToolContext, type ToolDownload } from './tools.js';
import { ProviderError, type ChatProvider, type Conversation, type ModelInfo, type ToolCall, type ToolResult, type TurnInput } from './types.js';

/**
 * Conversación del asistente con el editor: envía los mensajes del usuario al modelo, ejecuta las
 * herramientas que pide (preguntando antes las que borran o cambian muchas entidades) y le devuelve
 * los resultados, hasta que responde sin pedir más. La interfaz se repinta con el evento `changed`.
 */

export type ToolStatus = 'running' | 'pending' | 'done' | 'error' | 'declined';

export type ChatEntry =
  | { id: number; kind: 'user'; text: string }
  | { id: number; kind: 'assistant'; text: string; streaming: boolean }
  | {
      id: number;
      kind: 'tool';
      name: string;
      /** Nombre de la herramienta en el idioma de la interfaz. */
      label: string;
      args: Record<string, unknown>;
      status: ToolStatus;
      /** Resumen del resultado o del error. */
      summary?: string;
      /** Texto de la confirmación (estado `pending`). */
      confirm?: string;
      /** Avance (0–1) mientras se ejecuta, si la herramienta lo informa (procesos). */
      progress?: number;
      /** Fichero preparado (exportar): el chat muestra un botón para que el usuario lo descargue. */
      download?: ToolDownload;
      /** Imagen que ha visto el modelo (captura del mapa, como `data:` URL): el chat muestra una miniatura. */
      image?: string;
    }
  /**
   * Al terminar cada petición del usuario: tiempo total (`ms`), llamadas al modelo (`requests`) y tokens
   * sumados, si el proveedor los informa (`usage`; falta si ninguna respuesta los trajo).
   */
  | { id: number; kind: 'usage'; ms: number; requests: number; usage?: TokenUsage }
  | { id: number; kind: 'error'; text: string }
  | { id: number; kind: 'notice'; text: string };

/**
 * Qué está haciendo el asistente mientras está ocupado: esperando al modelo (`thinking`), recibiendo
 * su texto (`writing`), recibiendo la llamada a una herramienta (`preparing`), ejecutándola
 * (`running`) o esperando la confirmación del usuario (`confirm`). `since`: cuándo empezó la fase
 * (`Date.now()`); `tool`: etiqueta de la herramienta.
 */
export interface AssistantActivity {
  phase: 'thinking' | 'writing' | 'preparing' | 'running' | 'confirm';
  tool?: string;
  since: number;
}

/** Entrada nueva (sin id). */
type NewEntry = ChatEntry extends infer E ? (E extends ChatEntry ? Omit<E, 'id'> : never) : never;

export interface AssistantSessionOptions {
  provider: ChatProvider;
  model: string;
  modelInfo?: ModelInfo;
  /** Ediciones de más entidades que esto piden confirmación (los borrados, siempre). */
  confirmAbove: number;
}

/** Rondas de herramientas como mucho por cada mensaje del usuario. */
const MAX_ROUNDS = 25;
/** Tamaño máximo del resultado de una herramienta que se envía al modelo. */
const MAX_RESULT_CHARS = 20000;

/** Etiqueta de una herramienta para el chat. */
export const toolLabel = (name: string): string => (hasMessage(`core.ai.tool.${name}`) ? tr(`core.ai.tool.${name}` as CoreKey) : name);

/** Instrucciones del asistente (en inglés, como las herramientas; responde en el idioma de la interfaz). */
export function assistantSystemPrompt(locale = getLocale()): string {
  const lang = LOCALE_NAMES[locale] ?? locale;
  return [
    'You are the assistant of a web GIS vector editor (similar to a lightweight QGIS running in the browser). The user asks in natural language and you carry out the work with the tools, which act directly on their map.',
    '- Start by calling get_map_state to learn the layers, their fields and the selection. Refer to layers by id.',
    '- Do not ask for confirmation in the chat: the application itself asks the user before deleting or before editing many features. If a tool result says the user declined, do not retry.',
    '- Every edit can be undone (Ctrl+Z or the undo tool).',
    '- For geoprocessing (buffer, clip, dissolve, joins, statistics, select by location…) use list_processes, describe_process and run_process.',
    '- Read only the features you need (get_features returns at most 50); use the statistics processes for summaries of many features.',
    '- Distances and areas are in metres and square metres; coordinates are longitude/latitude in degrees (WGS84).',
    '- If a tool returns an error, fix the call when you can; otherwise explain the problem briefly.',
    '- Beyond editing data you can style layers (colours, categories, ranges, labels, visible scales), organise layers and groups, validate data and fix topology issues, configure topology and snapping, find and add WMS/WMTS services from the catalogue or OGC API Features, query a point (features, image layers, Spanish cadastre), change the basemap and scale, find places, run geometry operations on the selection (offset, buffer, orthogonalize, move, simplify, centerline…), copy and paste, and prepare exports.',
    '- To give features the ground height ("subir a cota", drape), run the process setzfromsurface: on the selection or whole layers, from a DEM (dem = the DEM files loaded by the user, e.g. LiDAR; ign5 / ign25 for Spain, global) or from a triangulation of 3D reference layers (saved terrain configurations: list_terrain_configs, save_terrain_config with test_where to check each WHERE; or ad-hoc rows). It only changes the Z of existing vertices, unless FOLLOW_TERRAIN is true (then it adds vertices along segments where the ground changes slope; only if the user asks for it).',
    '- If you can see images, look_at_map shows you the map (orthophoto, layers) segment_from_image cuts objects out of the orthophoto from one point inside each (the most accurate way to digitise what stands out: buildings, ponds, pools, fields), and draw_from_image traces what you see by hand (roads, lines, objects segmentation misses); positions in the units and order look_at_map says; zoom in enough first (about 0.3 m/pixel or less for buildings).',
    '- You can draw: create_features (from coordinates), create_shape (rectangles, circles, regular polygons, lines by length and bearing, also one on each selected feature) and edit_geometry (move, rotate, scale, replace…). When the user means a place on the map ("here", "this manhole"), ask them to tap it with pick_point instead of guessing. If they want to draw by hand, activate the tool with set_tool and tell them what to tap.',
    '- Exports are not saved by you: the chat shows a download button that the user taps.',
    `- Answer briefly, in the language of the user's interface (${lang}) unless the user writes in another language. Use plain text and short lists.`,
  ].join('\n');
}

export class AssistantSession {
  private readonly events = new Emitter<{ changed: undefined }>();
  private conversation: Conversation | null = null;
  private entriesList: ChatEntry[] = [];
  private seq = 0;
  private controller: AbortController | null = null;
  private confirmations = new Map<number, (ok: boolean) => void>();
  /** Resultados que no se han podido enviar (cancelación o error): van con el siguiente mensaje. */
  private pending: ToolResult[] = [];
  private activityState: AssistantActivity | null = null;
  private started = 0;
  /** Llamadas al modelo y tokens de la petición en curso. */
  private task: { requests: number; usage?: TokenUsage } = { requests: 0 };
  private totalUsage: TokenUsage | undefined;

  constructor(
    private readonly host: AssistantHost,
    private readonly opts: AssistantSessionOptions,
  ) {}

  get entries(): readonly ChatEntry[] {
    return this.entriesList;
  }

  /** Esperando al modelo o ejecutando herramientas. */
  get busy(): boolean {
    return this.controller !== null;
  }

  /** Fase actual mientras está ocupado (`null` si no). */
  get activity(): AssistantActivity | null {
    return this.busy ? this.activityState : null;
  }

  /** Cuándo se envió el mensaje en curso (`Date.now()`). */
  get startedAt(): number {
    return this.started;
  }

  private setActivity(phase: AssistantActivity['phase'], tool?: string): void {
    const cur = this.activityState;
    if (cur && cur.phase === phase && cur.tool === tool) return;
    this.activityState = { phase, ...(tool !== undefined ? { tool } : {}), since: Date.now() };
    this.changed();
  }

  get model(): string {
    return this.opts.model;
  }

  on(type: 'changed', fn: () => void): () => void {
    return this.events.on(type, fn);
  }

  private changed(): void {
    this.events.emit('changed', undefined);
  }

  private add<E extends ChatEntry>(e: NewEntry & { kind: E['kind'] }): E {
    const entry = { ...e, id: ++this.seq } as E;
    this.entriesList = [...this.entriesList, entry];
    this.changed();
    return entry;
  }

  private update(id: number, patch: Partial<ChatEntry>): void {
    this.entriesList = this.entriesList.map((e) => (e.id === id ? ({ ...e, ...patch } as ChatEntry) : e));
    this.changed();
  }

  private remove(id: number): void {
    this.entriesList = this.entriesList.filter((e) => e.id !== id);
    this.changed();
  }

  /** Envía un mensaje del usuario y sigue la conversación hasta que el modelo termina. */
  async send(text: string): Promise<void> {
    const msg = text.trim();
    if (!msg || this.busy) return;
    this.add({ kind: 'user', text: msg });
    const controller = new AbortController();
    this.controller = controller;
    this.started = Date.now();
    this.changed();
    const signal = controller.signal;
    this.conversation ??= this.opts.provider.createConversation({
      model: this.opts.model,
      system: assistantSystemPrompt(),
      // Sin visión (si se sabe), no se ofrecen las herramientas que devuelven imágenes
      tools: ASSISTANT_TOOLS.filter((t) => !t.vision || this.opts.modelInfo?.images !== false).map((t) => t.spec),
      ...(this.opts.modelInfo ? { modelInfo: this.opts.modelInfo } : {}),
    });
    this.task = { requests: 0 };
    let input: TurnInput = { kind: 'user', text: msg, ...(this.pending.length ? { results: this.pending } : {}) };
    this.pending = [];
    try {
      for (let round = 0; ; round++) {
        const turn = await this.turn(input, signal);
        if (!turn) return;
        if (turn.stop === 'refusal') this.add({ kind: 'notice', text: tr('core.ai.refusal') });
        else if (turn.stop === 'max-tokens') this.add({ kind: 'notice', text: tr('core.ai.maxTokens') });
        if (!turn.toolCalls.length) return;
        const results = await this.runTools(turn.toolCalls, signal);
        if (signal.aborted) {
          this.pending = results;
          return;
        }
        if (round + 1 >= MAX_ROUNDS) {
          // Para que el historial siga siendo válido, los resultados van con el siguiente mensaje
          this.pending = results;
          this.add({ kind: 'notice', text: tr('core.ai.tooManyRounds') });
          return;
        }
        input = { kind: 'tool-results', results };
      }
    } finally {
      const task = this.task;
      if (task.requests) this.add({ kind: 'usage', ms: Date.now() - this.started, requests: task.requests, ...(task.usage ? { usage: task.usage } : {}) });
      if (this.controller === controller) {
        this.controller = null;
        this.activityState = null;
      }
      for (const resolve of this.confirmations.values()) resolve(false);
      this.confirmations.clear();
      this.changed();
    }
  }

  /** Suma una llamada al modelo a la tarea en curso y al total de la conversación. */
  private count(u: TokenUsage | undefined): void {
    this.task.requests++;
    if (!u) return;
    this.task.usage = addUsage(this.task.usage, u);
    this.totalUsage = addUsage(this.totalUsage, u);
  }

  /** Tokens de toda la conversación (los que han informado las respuestas). */
  get usage(): TokenUsage | undefined {
    return this.totalUsage;
  }

  /** Un turno del modelo, con su texto en streaming. `null` si se ha cancelado o ha fallado. */
  private async turn(input: TurnInput, signal: AbortSignal) {
    const entry = this.add<Extract<ChatEntry, { kind: 'assistant' }>>({ kind: 'assistant', text: '', streaming: true });
    let text = '';
    this.setActivity('thinking');
    try {
      const turn = await this.conversation!.send(input, {
        signal,
        onText: (d) => {
          text += d;
          // Tras empezar una llamada a herramienta, el texto suelto no cambia la fase
          if (this.activityState?.phase !== 'preparing') this.setActivity('writing');
          this.update(entry.id, { text });
        },
        onToolCall: (name) => {
          if (text.trim()) this.update(entry.id, { streaming: false });
          this.setActivity('preparing', toolLabel(name));
        },
      });
      this.count(turn.usage);
      const final = turn.text || text;
      if (final.trim()) this.update(entry.id, { text: final, streaming: false });
      else this.remove(entry.id);
      return turn;
    } catch (err) {
      this.count(undefined);
      if (text.trim()) this.update(entry.id, { streaming: false });
      else this.remove(entry.id);
      // Los resultados de herramientas que no han llegado al modelo se envían con el siguiente mensaje
      if (input.results?.length) this.pending = input.results;
      if (signal.aborted || (err as Error)?.name === 'AbortError') this.add({ kind: 'notice', text: tr('core.ai.stopped') });
      else this.add({ kind: 'error', text: errorText(err) });
      return null;
    }
  }

  /** Ejecuta las herramientas pedidas, en orden. Tras una cancelación, las que faltan se dan por canceladas. */
  private async runTools(calls: ToolCall[], signal: AbortSignal): Promise<ToolResult[]> {
    const results: ToolResult[] = [];
    for (const call of calls) {
      if (signal.aborted) {
        results.push({ id: call.id, content: 'Cancelled by the user.', isError: true });
        continue;
      }
      const tool = getAssistantTool(call.name);
      const entry = this.add<Extract<ChatEntry, { kind: 'tool' }>>({ kind: 'tool', name: call.name, label: toolLabel(call.name), args: call.args, status: 'running' });
      this.setActivity('running', entry.label);
      // Avance en pasos de 1 % (los procesos lo informan muy a menudo)
      let shown = -1;
      const ctx: ToolContext = {
        host: this.host,
        signal,
        confirmAbove: this.opts.confirmAbove,
        model: this.opts.model,
        onProgress: (f) => {
          const pct = Math.floor(Math.max(0, Math.min(1, f)) * 100);
          if (pct === shown) return;
          shown = pct;
          this.update(entry.id, { progress: pct / 100 });
        },
      };
      if (!tool) {
        this.update(entry.id, { status: 'error', summary: tr('core.ai.unknownTool') });
        results.push({ id: call.id, content: `Unknown tool "${call.name}".`, isError: true });
        continue;
      }
      if ('__invalid_json' in call.args) {
        this.update(entry.id, { status: 'error', summary: tr('core.ai.badArgs') });
        results.push({ id: call.id, content: 'The arguments are not valid JSON.', isError: true });
        continue;
      }
      try {
        const question = tool.confirm?.(call.args, ctx) ?? null;
        if (question) {
          this.update(entry.id, { status: 'pending', confirm: question });
          this.setActivity('confirm', entry.label);
          const ok = await new Promise<boolean>((resolve) => this.confirmations.set(entry.id, resolve));
          this.confirmations.delete(entry.id);
          if (!ok) {
            this.update(entry.id, { status: 'declined', summary: tr('core.ai.declined') });
            results.push({ id: call.id, content: signal.aborted ? 'Cancelled by the user.' : 'The user declined this action.' });
            continue;
          }
          this.update(entry.id, { status: 'running' });
          this.setActivity('running', entry.label);
        }
        const out = await tool.run(call.args, ctx);
        this.update(entry.id, { status: 'done', summary: out.summary, progress: undefined, ...(out.download ? { download: out.download } : {}), ...(out.image ? { image: `data:${out.image.mediaType};base64,${out.image.data}` } : {}) });
        results.push({ id: call.id, content: clip(JSON.stringify(out.data ?? null)), ...(out.image ? { images: [out.image] } : {}) });
      } catch (err) {
        const message = err instanceof CadError ? tr(err.key) : ((err as Error)?.message ?? String(err));
        if (!(err instanceof ToolError) && !(err instanceof CadError)) console.error('[map-editor] error en la herramienta del asistente', call.name, err);
        this.update(entry.id, { status: 'error', summary: message, progress: undefined });
        results.push({ id: call.id, content: message, isError: true });
      }
    }
    return results;
  }

  /** Respuesta del usuario a una confirmación pendiente. */
  confirm(entryId: number, ok: boolean): void {
    this.confirmations.get(entryId)?.(ok);
  }

  /** Detiene la petición en curso (y rechaza las confirmaciones pendientes). */
  stop(): void {
    this.controller?.abort();
    for (const resolve of this.confirmations.values()) resolve(false);
  }

  /** Empieza una conversación nueva (borra el chat). */
  reset(): void {
    this.stop();
    this.conversation = null;
    this.pending = [];
    this.entriesList = [];
    this.changed();
  }
}

function clip(s: string): string {
  return s.length > MAX_RESULT_CHARS ? `${s.slice(0, MAX_RESULT_CHARS)}… [truncated: the result is too long; ask for less, e.g. fewer features or fields, or use offsets]` : s;
}

function errorText(err: unknown): string {
  if (err instanceof ProviderError) {
    if (err.network) return err.message;
    if (err.status === 401 || err.status === 403) return tr('core.ai.badKey', { detail: err.message });
    if (err.status === 429) return tr('core.ai.rateLimit', { detail: err.message });
    return tr('core.ai.providerError', { detail: err.message });
  }
  return tr('core.ai.providerError', { detail: (err as Error)?.message ?? String(err) });
}

function addUsage(a: TokenUsage | undefined, b: TokenUsage): TokenUsage {
  const cached = (a?.cached ?? 0) + (b.cached ?? 0);
  return { input: (a?.input ?? 0) + b.input, output: (a?.output ?? 0) + b.output, ...(cached ? { cached } : {}) };
}
