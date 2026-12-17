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

/** Imagen que acompaña al resultado de una herramienta (captura del mapa), en base64. */
export interface ToolImage {
  data: string;
  mediaType: 'image/jpeg' | 'image/png';
}

/** Resultado de una herramienta que se devuelve al modelo. */
export interface ToolResult {
  id: string;
  /** Texto (normalmente JSON) para el modelo. */
  content: string;
  isError?: boolean;
  /** Imágenes para los modelos que ven (solo se conservan las del último resultado que las tenga). */
  images?: ToolImage[];
}

/** Cómo ha terminado un turno del modelo. */
export type StopReason = 'end' | 'tool' | 'max-tokens' | 'refusal' | 'other';

/** Turno del asistente: texto y llamadas a herramientas. */
/** Tokens de una petición, si el proveedor los informa. `input` incluye los leídos de la caché (`cached`). */
export interface TokenUsage {
  input: number;
  output: number;
  cached?: number;
}

export interface AssistantTurn {
  text: string;
  toolCalls: ToolCall[];
  stop: StopReason;
  usage?: TokenUsage;
}

/** Lo que se envía al modelo en cada turno: un mensaje del usuario o los resultados de las herramientas. */
export type TurnInput =
  /** `results`: resultados de herramientas que quedaron sin enviar (petición cancelada o fallida), que van delante. */
  /** `audio`: grabación que acompaña al texto (WAV en base64), para los modelos que oyen. */
  | { kind: 'user'; text: string; results?: ToolResult[]; audio?: { data: string; format: 'wav' | 'mp3' } }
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
  /** Admite audio en la entrada. */
  audio?: boolean;
  /** Máximo de tokens de salida, si se conoce. */
  maxOutput?: number;
}

/** Opciones de una conversación. `forceTool`: el modelo debe responder llamando a esa herramienta. */
export interface ConversationOptions {
  model: string;
  system: string;
  tools: ToolSpec[];
  modelInfo?: ModelInfo;
  forceTool?: string;
}

export interface ChatProvider {
  listModels(signal?: AbortSignal): Promise<ModelInfo[]>;
  createConversation(opts: ConversationOptions): Conversation;
  /** Pasa una grabación a texto con un modelo de transcripción del proveedor (si lo tiene). */
  transcribe?(audio: Blob, opts: { model: string; language?: string; signal?: AbortSignal }): Promise<string>;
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
  /** Cómo se dictan los atributos (por defecto, `auto`). */
  dictation?: DictationMode;
  /** Modelo de transcripción del proveedor (vacío: el predefinido del proveedor, si lo hay). */
  transcribeModel?: string;
}

/**
 * Dictado de atributos: `browser` (reconocimiento de voz del navegador, el texto va al modelo),
 * `transcribe` (la grabación pasa a texto con el modelo de transcripción del proveedor), `audio` (la
 * grabación va directamente al modelo, si la entiende), `auto` (el primero disponible de `audio`,
 * `transcribe` y `browser`) u `off`.
 */
export type DictationMode = 'auto' | 'browser' | 'transcribe' | 'audio' | 'off';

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
