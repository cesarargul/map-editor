import { httpError } from './fetch.js';
import { ProviderError, type AssistantTurn, type TokenUsage, type ChatProvider, type Conversation, type ConversationOptions, type ModelInfo, type SendOptions, type StopReason, type ToolCall, type ToolSpec, type TurnInput } from './types.js';

/**
 * Proveedor con la API de chat de OpenAI (`/chat/completions`), que siguen OpenAI, Gemini,
 * OpenRouter, OpenCode (Go y Console), Mistral, Ollama, LM Studio… Las respuestas llegan en streaming (SSE).
 */

type OaPart = { type: 'text'; text: string } | { type: 'input_audio'; input_audio: { data: string; format: string } } | { type: 'image_url'; image_url: { url: string } };
type OaContent = string | null | OaPart[];

interface OaMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: OaContent;
  tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
  tool_call_id?: string;
}

interface OaModel {
  id: string;
  name?: string;
  /** OpenRouter: parámetros que admite el modelo (`tools`…). */
  supported_parameters?: string[];
  /** OpenRouter: modalidades de entrada. */
  architecture?: { input_modalities?: string[] };
  top_provider?: { max_completion_tokens?: number | null };
}

export interface OpenAiOptions {
  baseUrl: string;
  apiKey: string;
  fetch: typeof fetch;
  /**
   * Cabecera con un identificador por conversación (OpenCode Go exige `x-opencode-session` para
   * encaminar las peticiones y aprovechar la caché; sin ella responde 400 MissingSessionID).
   */
  sessionHeader?: string;
}

export class OpenAiProvider implements ChatProvider {
  constructor(private readonly opts: OpenAiOptions) {}

  private url(path: string): string {
    return `${this.opts.baseUrl.replace(/\/+$/, '')}${path}`;
  }

  /** Pide los tokens usados al final del streaming (se desactiva si el servidor rechaza la opción). */
  streamUsage = true;

  get sessionHeader(): string | undefined {
    return this.opts.sessionHeader;
  }

  headers(): Record<string, string> {
    return { 'Content-Type': 'application/json', ...(this.opts.apiKey ? { Authorization: `Bearer ${this.opts.apiKey}` } : {}) };
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    const res = await this.opts.fetch(this.url('/models'), { headers: this.headers(), ...(signal ? { signal } : {}) });
    if (!res.ok) throw await httpError(res);
    const body = (await res.json()) as { data?: OaModel[]; models?: OaModel[] };
    const list = body.data ?? body.models ?? [];
    return list
      .filter((m) => m && typeof m.id === 'string')
      .map((m) => {
        const info: ModelInfo = { id: m.id };
        if (m.name && m.name !== m.id) info.name = m.name;
        if (m.supported_parameters) info.tools = m.supported_parameters.includes('tools');
        if (m.architecture?.input_modalities) {
          info.images = m.architecture.input_modalities.includes('image');
          info.audio = m.architecture.input_modalities.includes('audio');
        }
        if (m.top_provider?.max_completion_tokens) info.maxOutput = m.top_provider.max_completion_tokens;
        return info;
      })
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  createConversation(opts: ConversationOptions): Conversation {
    return new OpenAiConversation(this, this.opts.fetch, this.url('/chat/completions'), opts.model, opts.system, opts.tools, opts.forceTool);
  }

  /** `/audio/transcriptions` (Whisper y compatibles): la grabación tal cual, en un formulario. */
  async transcribe(audio: Blob, opts: { model: string; language?: string; signal?: AbortSignal }): Promise<string> {
    const form = new FormData();
    const ext = /mp4|m4a|aac/.test(audio.type) ? 'm4a' : /ogg/.test(audio.type) ? 'ogg' : /wav/.test(audio.type) ? 'wav' : /mpeg|mp3/.test(audio.type) ? 'mp3' : 'webm';
    form.append('file', audio, `dictado.${ext}`);
    form.append('model', opts.model);
    if (opts.language) form.append('language', opts.language);
    form.append('response_format', 'json');
    const headers: Record<string, string> = this.opts.apiKey ? { Authorization: `Bearer ${this.opts.apiKey}` } : {};
    const res = await this.opts.fetch(this.url('/audio/transcriptions'), { method: 'POST', headers, body: form, ...(opts.signal ? { signal: opts.signal } : {}) });
    if (!res.ok) throw await httpError(res);
    const body = (await res.json()) as { text?: string };
    return (body.text ?? '').trim();
  }
}

class OpenAiConversation implements Conversation {
  private readonly messages: OaMessage[];
  /** Identificador de la conversación para `sessionHeader`. */
  private readonly sessionId = newSessionId();

  constructor(
    private readonly provider: OpenAiProvider,
    private readonly fetchImpl: typeof fetch,
    private readonly endpoint: string,
    private readonly model: string,
    system: string,
    private readonly tools: ToolSpec[],
    private readonly forceTool?: string,
  ) {
    this.messages = [{ role: 'system', content: system }];
  }

  async send(input: TurnInput, opts: SendOptions = {}): Promise<AssistantTurn> {
    const added: OaMessage[] = (input.results ?? []).map((r) => ({ role: 'tool' as const, tool_call_id: r.id, content: r.isError ? `ERROR: ${r.content}` : r.content }));
    // Los mensajes de herramienta solo admiten texto: las imágenes van en un mensaje de usuario a continuación
    const images = (input.results ?? []).flatMap((r) => (r.images ?? []).map((im) => ({ id: r.id, im })));
    if (images.length) {
      dropImages(this.messages);
      added.push({ role: 'user', content: [{ type: 'text', text: `Image(s) returned by the tool call ${[...new Set(images.map((x) => x.id))].join(', ')}.` }, ...images.map(({ im }) => ({ type: 'image_url' as const, image_url: { url: `data:${im.mediaType};base64,${im.data}` } }))] });
    }
    if (input.kind === 'user') {
      added.push({
        role: 'user',
        content: input.audio ? [{ type: 'text', text: input.text }, { type: 'input_audio', input_audio: { data: input.audio.data, format: input.audio.format } }] : input.text,
      });
    }
    const body = {
      model: this.model,
      stream: true,
      // Tokens usados al final del streaming; si el servidor no admite la opción, se repite sin ella
      ...(this.provider.streamUsage ? { stream_options: { include_usage: true } } : {}),
      messages: [...this.messages, ...added],
      ...(this.tools.length ? { tools: this.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })) } : {}),
      ...(this.forceTool ? { tool_choice: { type: 'function', function: { name: this.forceTool } } } : {}),
    };
    const post = (b: object) =>
      this.fetchImpl(this.endpoint, { method: 'POST', headers: { ...this.provider.headers(), ...(this.provider.sessionHeader ? { [this.provider.sessionHeader]: this.sessionId } : {}), Accept: 'text/event-stream' }, body: JSON.stringify(b), ...(opts.signal ? { signal: opts.signal } : {}) });
    let res = await post(body);
    if (!res.ok && res.status === 400 && 'stream_options' in body) {
      const err = await httpError(res);
      if (!/stream_options|include_usage/i.test(err.message)) throw err;
      this.provider.streamUsage = false;
      const { stream_options: _omit, ...plain } = body;
      res = await post(plain);
    }
    if (!res.ok) throw await httpError(res);
    const turn = (res.headers.get('Content-Type') ?? '').includes('text/event-stream') || !res.headers.get('Content-Type') ? await readStream(res, opts.onText, opts.onToolCall) : readJson((await res.json()) as ChatCompletion, opts.onText);
    // Solo se guarda el turno si ha ido bien (si falla, el usuario puede repetir el mensaje)
    this.messages.push(...added, {
      role: 'assistant',
      content: turn.text || null,
      ...(turn.toolCalls.length ? { tool_calls: turn.toolCalls.map((c) => ({ id: c.id, type: 'function' as const, function: { name: c.name, arguments: JSON.stringify(c.args) } })) } : {}),
    });
    return turn;
  }
}

interface ChatCompletion {
  usage?: OaUsage;
  choices?: Array<{ message?: { content?: string | null; tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }> }; finish_reason?: string | null }>;
}

interface OaUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number } | null;
}

function usageOf(u: OaUsage | null | undefined): TokenUsage | undefined {
  if (!u || (u.prompt_tokens === undefined && u.completion_tokens === undefined)) return undefined;
  const cached = u.prompt_tokens_details?.cached_tokens ?? 0;
  return { input: u.prompt_tokens ?? 0, output: u.completion_tokens ?? 0, ...(cached ? { cached } : {}) };
}

interface StreamChunk {
  usage?: OaUsage | null;
  choices?: Array<{ delta?: { content?: string | null; tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }> }; finish_reason?: string | null }>;
  error?: { message?: string };
}

const stopOf = (finish: string | null | undefined, calls: number): StopReason =>
  calls ? 'tool' : finish === 'length' ? 'max-tokens' : finish === 'content_filter' ? 'refusal' : finish === 'stop' || !finish ? 'end' : finish === 'tool_calls' ? 'tool' : 'other';

let callSeq = 0;

/** Argumentos de una llamada: JSON (vacío = sin argumentos). */
function parseArgs(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  try {
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : { value: v };
  } catch {
    return { __invalid_json: raw };
  }
}

function readJson(body: ChatCompletion, onText?: (d: string) => void): AssistantTurn {
  const choice = body.choices?.[0];
  const text = choice?.message?.content ?? '';
  if (text) onText?.(text);
  const toolCalls: ToolCall[] = (choice?.message?.tool_calls ?? []).map((c) => ({ id: c.id || `call_${++callSeq}`, name: c.function?.name ?? '', args: parseArgs(c.function?.arguments ?? '') }));
  const usage = usageOf(body.usage);
  return { text, toolCalls, stop: stopOf(choice?.finish_reason, toolCalls.length), ...(usage ? { usage } : {}) };
}

async function readStream(res: Response, onText?: (d: string) => void, onToolCall?: (name: string) => void): Promise<AssistantTurn> {
  if (!res.body) throw new ProviderError('Empty response');
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  let text = '';
  let finish: string | null = null;
  let usage: TokenUsage | undefined;
  const calls = new Map<number, { id: string; name: string; args: string }>();
  const announced = new Set<number>();
  const announce = (i: number) => {
    const name = calls.get(i)?.name;
    if (!name || announced.has(i)) return;
    announced.add(i);
    onToolCall?.(name);
  };
  const handle = (data: string) => {
    if (data === '[DONE]') return;
    let chunk: StreamChunk;
    try {
      chunk = JSON.parse(data) as StreamChunk;
    } catch {
      return;
    }
    if (chunk.error) throw new ProviderError(chunk.error.message ?? 'Error');
    // Con `include_usage` el último fragmento trae los tokens (sin `choices`)
    usage = usageOf(chunk.usage) ?? usage;
    const choice = chunk.choices?.[0];
    if (!choice) return;
    const d = choice.delta;
    if (d?.content) {
      text += d.content;
      onText?.(d.content);
    }
    for (const tc of d?.tool_calls ?? []) {
      const i = tc.index ?? calls.size;
      const cur = calls.get(i) ?? { id: '', name: '', args: '' };
      if (tc.id) cur.id = tc.id;
      if (tc.function?.name) cur.name += tc.function.name;
      // El nombre puede llegar en trozos: se avisa cuando llega un fragmento sin él o empieza otra llamada
      else announce(i);
      for (const j of calls.keys()) if (j !== i) announce(j);
      if (tc.function?.arguments) cur.args += tc.function.arguments;
      calls.set(i, cur);
    }
    if (choice.finish_reason) finish = choice.finish_reason;
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (value) buf += value;
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).replace(/\r$/, '');
      buf = buf.slice(nl + 1);
      if (line.startsWith('data:')) handle(line.slice(5).trim());
    }
    if (done) break;
  }
  if (buf.startsWith('data:')) handle(buf.slice(5).trim());
  for (const i of calls.keys()) announce(i);
  const toolCalls: ToolCall[] = [...calls.entries()]
    .sort((a, b) => a[0] - b[0])
    .filter(([, c]) => c.name)
    .map(([, c]) => ({ id: c.id || `call_${++callSeq}`, name: c.name, args: parseArgs(c.args) }));
  return { text, toolCalls, stop: stopOf(finish, toolCalls.length), ...(usage ? { usage } : {}) };
}

/** Quita las imágenes de los mensajes anteriores (solo viaja la última captura). */
function dropImages(messages: OaMessage[]): void {
  for (const m of messages) {
    if (!Array.isArray(m.content) || !m.content.some((p) => p.type === 'image_url')) continue;
    m.content = [...m.content.filter((p) => p.type !== 'image_url'), { type: 'text', text: '[image omitted: an older capture]' }];
  }
}

function newSessionId(): string {
  const c = globalThis.crypto;
  if (c?.randomUUID) return c.randomUUID();
  return `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}
