/**
 * Tipos del asistente IA: la interfaz común de los proveedores (Anthropic y los compatibles con
 * OpenAI) y la de las herramientas que la IA puede llamar.
 */

/** Esquema JSON (el subconjunto que usan las herramientas). */
export interface JsonSchema {
  type?: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null' | Array<'string' | 'number' | 'integer' | 'boolean' | 'null' | 'array' | 'object'>;
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: readonly unknown[];
  minimum?: number;
  maximum?: number;
  additionalProperties?: boolean | JsonSchema;
  minItems?: number;
  maxItems?: number;
}

/** Herramienta tal y como se describe al modelo. */
export interface ToolSpec {
  name: string;
  description: string;
  parameters: JsonSchema;
}

/** Llamada a una herramienta pedida por el modelo. */
export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

/** Resultado de una herramienta que se devuelve al modelo. */
export interface ToolResult {
  id: string;
  /** Texto (normalmente JSON) para el modelo. */
  content: string;
  isError?: boolean;
}

/** Cómo ha terminado un turno del modelo. */
export type StopReason = 'end' | 'tool' | 'max-tokens' | 'refusal' | 'other';

/** Turno del asistente: texto y llamadas a herramientas. */
export interface AssistantTurn {
  text: string;
  toolCalls: ToolCall[];
  stop: StopReason;
}

/** Lo que se envía al modelo en cada turno: un mensaje del usuario o los resultados de las herramientas. */
export type TurnInput =
  /** `results`: resultados de herramientas que quedaron sin enviar (petición cancelada o fallida), que van delante. */
  | { kind: 'user'; text: string; results?: ToolResult[] }
  | { kind: 'tool-results'; results: ToolResult[] };

export interface SendOptions {
  signal?: AbortSignal;
  /** Fragmentos de texto según llegan (streaming). */
  onText?: (delta: string) => void;
  /** El modelo empieza a escribir la llamada a una herramienta (sus argumentos pueden tardar en llegar). */
  onToolCall?: (name: string) => void;
}

/**
 * Conversación con un modelo. Guarda el historial en el formato propio del proveedor (por ejemplo,
 * Anthropic exige devolver sin cambios los bloques de razonamiento).
 */
export interface Conversation {
  send(input: TurnInput, opts?: SendOptions): Promise<AssistantTurn>;
}

/** Modelo disponible con la clave del usuario. `undefined` en una capacidad = el proveedor no lo dice. */
export interface ModelInfo {
  id: string;
  name?: string;
  tools?: boolean;
  images?: boolean;
  /** Máximo de tokens de salida, si se conoce. */
  maxOutput?: number;
}

export interface ChatProvider {
  listModels(signal?: AbortSignal): Promise<ModelInfo[]>;
  createConversation(opts: { model: string; system: string; tools: ToolSpec[]; modelInfo?: ModelInfo }): Conversation;
}

/** Formato de la API. */
export type ProviderKind = 'anthropic' | 'openai';

/** Configuración del asistente que elige el usuario (se guarda en su navegador). */
export interface AssistantSettings {
  /** Proveedor predefinido (`PROVIDER_PRESETS`) o `custom`. */
  provider: string;
  /** URL base de la API (la del proveedor o la escrita por el usuario). */
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Ediciones de más entidades que esto piden confirmación (los borrados, siempre). */
  confirmAbove: number;
}

/** Error de un proveedor con un mensaje para el usuario. */
export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    /** Fallo de red o CORS (no ha llegado respuesta). */
    readonly network = false,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}
