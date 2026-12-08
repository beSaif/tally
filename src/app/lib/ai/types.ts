/**
 * Provider-neutral AI contract (browser side). Every model call in the app goes through
 * `client.ts` with these shapes; `providers/*` translate them to Gemini, OpenAI or Anthropic.
 *
 * Keys never leave the device except to the provider they belong to, and never appear in an
 * AiError message (adapters redact them).
 */

export type ProviderId = 'gemini' | 'openai' | 'anthropic';
export const PROVIDERS: readonly ProviderId[] = ['gemini', 'openai', 'anthropic'];

/** Which job a call is for: fast = logging + quick answers; deep = analysis. */
export type Tier = 'fast' | 'deep';

/** A model choice as stored in settings. */
export type ModelRef = { provider: ProviderId; model: string };
/** A model choice ready to call: the ref plus the key for its provider. */
export type ResolvedModel = ModelRef & { key: string };

export type AiErrorCode =
  | 'invalid_key'
  | 'model_not_found'
  | 'quota'
  | 'network'
  | 'bad_response'
  | 'unknown'
  | 'aborted'
  /** Audio was sent to a provider/model that cannot take it, and no other key could transcribe it. */
  | 'audio_unsupported';

export class AiError extends Error {
  readonly code: AiErrorCode;
  readonly status?: number;
  readonly provider?: ProviderId;
  constructor(code: AiErrorCode, message: string, status?: number, provider?: ProviderId) {
    super(message);
    this.name = 'AiError';
    this.code = code;
    if (status !== undefined) this.status = status;
    if (provider !== undefined) this.provider = provider;
  }
}

export type KeyCheck = { ok: true; model: string } | { ok: false; code: AiErrorCode; message: string };

/** Content of a user turn. `data` is base64 without a data: prefix. */
export type Part =
  | { kind: 'text'; text: string }
  | { kind: 'image'; mimeType: string; data: string }
  /** Always 16 kHz mono WAV ('audio/wav') by the time it reaches a provider. */
  | { kind: 'audio'; mimeType: string; data: string };

/** JSON Schema subset understood by all three providers: type, properties, items, enum, required, description, nullable. */
export type JsonSchema = {
  type: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean';
  description?: string;
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  enum?: readonly string[];
  required?: readonly string[];
  nullable?: boolean;
  /** Gemini-only hint; other adapters drop it. */
  propertyOrdering?: readonly string[];
};

export type ToolDef = { name: string; description: string; parameters: JsonSchema };
export type ToolCall = { id: string; name: string; args: Record<string, unknown> };
export type ToolResult = { id: string; name: string; content: string };

export type ChatMessage =
  | { role: 'user'; parts: Part[] }
  | {
      role: 'assistant';
      text: string;
      toolCalls: ToolCall[];
      /**
       * Opaque native content the adapter that produced this turn needs replayed verbatim
       * (Gemini thought signatures, Anthropic content blocks). Adapters ignore it when it was
       * produced by another provider.
       */
      native?: { provider: ProviderId; content: unknown };
    }
  | { role: 'tool'; results: ToolResult[] };

export type GenerateRequest = {
  system: string;
  messages: ChatMessage[];
  /** Ignored by models that reject it (adapters retry once without it). */
  temperature?: number;
  /**
   * Structured output. Native where the provider has it (Gemini responseSchema, OpenAI
   * json_object); otherwise the adapter appends the schema to the system prompt. Callers still
   * parse leniently: `text` may carry ```json fences.
   */
  json?: { schema: JsonSchema };
  tools?: ToolDef[];
  /** 'off' (default) = fastest; 'on' = let the model reason (Gemini thinking budget, etc.). */
  thinking?: 'off' | 'on';
  maxTokens?: number;
};

export type GenerateResult = {
  text: string;
  toolCalls: ToolCall[];
  /** Store on the assistant ChatMessage so the next turn can replay it. */
  native?: { provider: ProviderId; content: unknown };
};

export type CallOptions = {
  signal?: AbortSignal;
  /**
   * Receives the answer's text as it arrives. Adapters that can stream ask the provider for a
   * stream when this is set (never for a json request); the result is the same either way.
   */
  onText?: (delta: string) => void;
};

export interface ProviderAdapter {
  readonly id: ProviderId;
  /** Whether `model` accepts audio parts directly. */
  acceptsAudio(model: string): boolean;
  generate(model: string, key: string, req: GenerateRequest, opts?: CallOptions): Promise<GenerateResult>;
  /** Never throws except AiError('aborted'). */
  checkKey(model: string, key: string, opts?: CallOptions): Promise<KeyCheck>;
  /** Model ids usable for text generation with this key, sorted newest/most relevant first. [] on failure. */
  listModels(key: string, opts?: CallOptions): Promise<string[]>;
  /** Verbatim transcript of a 16 kHz WAV, or null when this provider cannot transcribe. */
  transcribe?(key: string, wavBase64: string, opts?: CallOptions & { language?: string }): Promise<string>;
}
