import { AnthropicProvider } from './anthropic.js';
import { providerFetch } from './fetch.js';
import { OpenAiProvider } from './openai.js';
import type { AssistantSettings, ChatProvider, ProviderKind } from './types.js';

/** Proveedor predefinido del diálogo de configuración. */
export interface ProviderPreset {
  id: string;
  name: string;
  kind: ProviderKind;
  baseUrl: string;
  /** Hace falta clave (los modelos locales no la piden). */
  needsKey: boolean;
  /** Página donde se crea la clave. */
  keyUrl?: string;
  /** Se ejecuta en el propio equipo (los datos no salen de él). */
  local?: boolean;
  /** Modelo de transcripción de voz predefinido (`/audio/transcriptions`). */
  transcribeModel?: string;
}

export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  { id: 'anthropic', name: 'Anthropic (Claude)', kind: 'anthropic', baseUrl: 'https://api.anthropic.com', needsKey: true, keyUrl: 'https://platform.claude.com/settings/keys' },
  { id: 'openai', name: 'OpenAI', kind: 'openai', baseUrl: 'https://api.openai.com/v1', needsKey: true, keyUrl: 'https://platform.openai.com/api-keys', transcribeModel: 'gpt-4o-mini-transcribe' },
  { id: 'gemini', name: 'Google Gemini', kind: 'openai', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', needsKey: true, keyUrl: 'https://aistudio.google.com/apikey' },
  { id: 'openrouter', name: 'OpenRouter', kind: 'openai', baseUrl: 'https://openrouter.ai/api/v1', needsKey: true, keyUrl: 'https://openrouter.ai/keys' },
  { id: 'opencode', name: 'OpenCode Zen', kind: 'openai', baseUrl: 'https://opencode.ai/zen/v1', needsKey: true },
  { id: 'ollama', name: 'Ollama', kind: 'openai', baseUrl: 'http://localhost:11434/v1', needsKey: false, local: true },
  { id: 'lmstudio', name: 'LM Studio', kind: 'openai', baseUrl: 'http://localhost:1234/v1', needsKey: false, local: true },
  { id: 'custom', name: '', kind: 'openai', baseUrl: '', needsKey: false },
];

export const getPreset = (id: string): ProviderPreset => PROVIDER_PRESETS.find((p) => p.id === id) ?? PROVIDER_PRESETS.at(-1)!;

/** Ediciones de más entidades que esto piden confirmación, por defecto. */
export const DEFAULT_CONFIRM_ABOVE = 50;

export const defaultAssistantSettings = (): AssistantSettings => ({ provider: 'anthropic', baseUrl: getPreset('anthropic').baseUrl, apiKey: '', model: '', confirmAbove: DEFAULT_CONFIRM_ABOVE });

/** La configuración permite conversar (proveedor, URL, clave si hace falta y modelo). */
export function isAssistantConfigured(s: AssistantSettings | null | undefined): boolean {
  if (!s || !s.baseUrl.trim() || !s.model.trim()) return false;
  return !getPreset(s.provider).needsKey || !!s.apiKey.trim();
}

/**
 * Crea el cliente del proveedor. `proxy` (el proxy CORS del editor) se usa solo si la petición
 * directa falla por red o CORS; `baseFetch` permite probarlo sin red.
 */
export function createProvider(s: AssistantSettings, opts: { proxy?: string | null; fetch?: typeof fetch } = {}): ChatProvider {
  const f = providerFetch(opts.proxy ?? null, opts.fetch);
  const base = { baseUrl: s.baseUrl.trim(), apiKey: s.apiKey.trim(), fetch: f };
  return getPreset(s.provider).kind === 'anthropic' ? new AnthropicProvider(base) : new OpenAiProvider(base);
}
