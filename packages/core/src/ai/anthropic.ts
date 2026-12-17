import type Anthropic from '@anthropic-ai/sdk';
import { tr } from '../messages/index.js';
import { ProviderError, type AssistantTurn, type ChatProvider, type Conversation, type ConversationOptions, type ModelInfo, type SendOptions, type StopReason, type ToolSpec, type TurnInput } from './types.js';

/**
 * Proveedor de Anthropic (Claude) con su SDK oficial, que se carga solo al usarlo. La conversación
 * guarda el contenido de cada respuesta tal cual (bloques de razonamiento y de respaldo incluidos),
 * como pide la API.
 */

type Sdk = typeof import('@anthropic-ai/sdk');
let sdk: Promise<Sdk> | null = null;
const loadSdk = (): Promise<Sdk> => (sdk ??= import('@anthropic-ai/sdk'));

/**
 * Modelos con respaldo en el servidor: si el modelo rechaza la petición por sus filtros de
 * seguridad, la API la repite con otro modelo en la misma llamada.
 */
const FALLBACK_MODELS = new Set(['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5']);
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

/** Tokens de salida por turno si el modelo no dice su máximo. */
const DEFAULT_MAX_OUTPUT = 8192;
const MAX_OUTPUT_CAP = 32000;

export interface AnthropicOptions {
  baseUrl: string;
  apiKey: string;
  fetch: typeof fetch;
}

export class AnthropicProvider implements ChatProvider {
  private client: Promise<Anthropic> | null = null;

  constructor(private readonly opts: AnthropicOptions) {}

  getClient(): Promise<Anthropic> {
    return (this.client ??= loadSdk().then(
      (m) =>
        new m.default({
          apiKey: this.opts.apiKey,
          baseURL: this.opts.baseUrl.replace(/\/+$/, '').replace(/\/v1$/, ''),
          // La clave es del propio usuario y se queda en su navegador
          dangerouslyAllowBrowser: true,
          fetch: this.opts.fetch,
          maxRetries: 1,
        }),
    ));
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    const client = await this.getClient();
    const out: ModelInfo[] = [];
    try {
      for await (const m of client.models.list({ limit: 100 }, signal ? { signal } : {})) {
        const info: ModelInfo = { id: m.id, name: m.display_name, tools: true, audio: false };
        if (m.capabilities) info.images = m.capabilities.image_input.supported;
        if (m.max_tokens) info.maxOutput = m.max_tokens;
        if (m.lifecycle !== 'retired') out.push(info);
      }
    } catch (err) {
      throw await providerError(err);
    }
    return out;
  }

  createConversation(opts: ConversationOptions): Conversation {
    return new AnthropicConversation(this, opts.model, opts.system, opts.tools, Math.min(opts.modelInfo?.maxOutput ?? DEFAULT_MAX_OUTPUT, MAX_OUTPUT_CAP), opts.forceTool);
  }
}

class AnthropicConversation implements Conversation {
  private readonly messages: Anthropic.Beta.BetaMessageParam[] = [];

  constructor(
    private readonly provider: AnthropicProvider,
    private readonly model: string,
    private readonly system: string,
    private readonly tools: ToolSpec[],
    private readonly maxTokens: number,
    private readonly forceTool?: string,
  ) {}

  async send(input: TurnInput, opts: SendOptions = {}): Promise<AssistantTurn> {
    if (input.kind === 'user' && input.audio) throw new ProviderError(tr('core.ai.noAudio'));
    const client = await this.provider.getClient();
    const blocks: Anthropic.Beta.BetaContentBlockParam[] = (input.results ?? []).map((r) => ({
      type: 'tool_result' as const,
      tool_use_id: r.id,
      content: r.images?.length
        ? [{ type: 'text' as const, text: r.content }, ...r.images.map((im) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: im.mediaType, data: im.data } }))]
        : r.content,
      ...(r.isError ? { is_error: true } : {}),
    }));
    // Solo la última captura viaja con su imagen: las anteriores ocupan mucho y ya no sirven
    if (input.results?.some((r) => r.images?.length)) dropImages(this.messages);
    if (input.kind === 'user') blocks.push({ type: 'text', text: input.text });
    const added: Anthropic.Beta.BetaMessageParam = { role: 'user', content: blocks };
    const fallback = FALLBACK_MODELS.has(this.model);
    let message: Anthropic.Beta.BetaMessage;
    try {
      const stream = client.beta.messages.stream(
        {
          model: this.model,
          max_tokens: this.maxTokens,
          system: this.system,
          // Caché automática del prefijo (herramientas, instrucciones e historial)
          cache_control: { type: 'ephemeral' },
          tools: this.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters as Anthropic.Beta.BetaTool.InputSchema })),
          messages: [...this.messages, added],
          ...(this.forceTool ? { tool_choice: { type: 'tool' as const, name: this.forceTool } } : {}),
          ...(fallback ? { betas: [FALLBACK_BETA], fallbacks: 'default' as const } : {}),
        },
        opts.signal ? { signal: opts.signal } : {},
      );
      if (opts.onText) stream.on('text', opts.onText);
      const onToolCall = opts.onToolCall;
      if (onToolCall) stream.on('streamEvent', (ev) => ev.type === 'content_block_start' && ev.content_block.type === 'tool_use' && onToolCall(ev.content_block.name));
      message = await stream.finalMessage();
    } catch (err) {
      throw await providerError(err);
    }
    this.messages.push(added, { role: 'assistant', content: message.content });
    let text = '';
    const toolCalls: AssistantTurn['toolCalls'] = [];
    for (const b of message.content) {
      if (b.type === 'text') text += b.text;
      else if (b.type === 'tool_use') toolCalls.push({ id: b.id, name: b.name, args: (b.input ?? {}) as Record<string, unknown> });
    }
    const stop: StopReason = message.stop_reason === 'refusal' ? 'refusal' : message.stop_reason === 'max_tokens' ? 'max-tokens' : toolCalls.length ? 'tool' : message.stop_reason === 'end_turn' ? 'end' : 'other';
    // Una llamada cortada por un rechazo o por el límite de tokens no se ejecuta
    const u = message.usage;
    const cached = u?.cache_read_input_tokens ?? 0;
    const usage = u ? { input: (u.input_tokens ?? 0) + cached + (u.cache_creation_input_tokens ?? 0), output: u.output_tokens ?? 0, ...(cached ? { cached } : {}) } : undefined;
    return { text, toolCalls: stop === 'tool' ? toolCalls : [], stop, ...(usage ? { usage } : {}) };
  }
}

/**
 * Quita las imágenes de los resultados de herramientas anteriores (se cambian por un aviso). Los bloques
 * de razonamiento (`thinking`) van firmados con todo lo anterior a ellos: cambiar un mensaje previo a uno
 * hace que la API rechace la petición, así que solo se tocan los mensajes posteriores al último que los
 * tenga (con razonamiento, las imágenes se quedan y la caché del prefijo abarata repetirlas).
 */
export function dropImages(messages: Anthropic.Beta.BetaMessageParam[]): void {
  let from = 0;
  messages.forEach((m, i) => {
    if (m.role === 'assistant' && Array.isArray(m.content) && m.content.some((b) => b.type === 'thinking' || b.type === 'redacted_thinking')) from = i + 1;
  });
  for (const m of messages.slice(from)) {
    if (m.role !== 'user' || typeof m.content === 'string') continue;
    for (const b of m.content) {
      if (b.type !== 'tool_result' || !Array.isArray(b.content)) continue;
      if (!b.content.some((c) => c.type === 'image')) continue;
      b.content = [...b.content.filter((c) => c.type !== 'image'), { type: 'text', text: '[image omitted: an older capture]' }];
    }
  }
}

/** Convierte los errores del SDK en `ProviderError` (los de red ya vienen así de `providerFetch`). */
async function providerError(err: unknown): Promise<unknown> {
  if ((err as Error)?.name === 'AbortError' || err instanceof ProviderError) return err;
  const m = await loadSdk();
  if (err instanceof m.APIUserAbortError) return Object.assign(new Error('Aborted'), { name: 'AbortError' });
  if (err instanceof m.APIConnectionError) return (err as { cause?: unknown }).cause instanceof ProviderError ? (err as { cause: ProviderError }).cause : new ProviderError(err.message, undefined, true);
  if (err instanceof m.APIError) {
    const body = err.error as { error?: { message?: string } } | undefined;
    return new ProviderError(`HTTP ${err.status ?? ''}: ${body?.error?.message ?? err.message}`.trim(), err.status ?? undefined);
  }
  return err;
}
