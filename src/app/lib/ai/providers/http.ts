/**
 * Transport helpers shared by the provider adapters: fetch with abort/network mapping, body
 * reading, key redaction and AiError construction. Adapters stay thin on top of these.
 *
 * Keys never appear in an AiError message: every message that can carry server text goes
 * through `redact`.
 */
import type { AiErrorCode, JsonSchema, ProviderId } from '../types';
import { AiError } from '../types';

export const MAX_MESSAGE_LENGTH = 300;

export const PROVIDER_NAMES: Record<ProviderId, string> = { gemini: 'Gemini', openai: 'OpenAI', anthropic: 'Anthropic' };

/** Key shapes that must never survive into a message, even when the key itself is not at hand. */
const KEY_SHAPES = [/AIza[0-9A-Za-z_-]{30,}/g, /sk-ant-[0-9A-Za-z_-]{8,}/g, /sk-[0-9A-Za-z_-]{16,}/g];

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAbortError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'AbortError';
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Cuts at `max` UTF-16 units without splitting a surrogate pair. */
export function clip(text: string, max: number = MAX_MESSAGE_LENGTH): string {
  if (text.length <= max) return text;
  let cut = max - 1;
  const code = text.charCodeAt(cut - 1);
  if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
  return `${text.slice(0, cut).trimEnd()}…`;
}

/** Single-line message (<= 300 chars) that can never carry the key. */
export function redact(message: string, key: string, extraPatterns: RegExp[] = []): string {
  let out = message;
  if (key.length >= 8) out = out.split(key).join('[key]');
  for (const pattern of [...KEY_SHAPES, ...extraPatterns]) out = out.replace(pattern, '[key]');
  return clip(oneLine(out));
}

export function defaultMessage(code: AiErrorCode, provider: ProviderId, model?: string): string {
  const name = PROVIDER_NAMES[provider];
  switch (code) {
    case 'invalid_key':
      return `${name} rejected the API key.`;
    case 'model_not_found':
      return model ? `Model not found: ${model}.` : 'Model not found.';
    case 'quota':
      return `${name} is out of requests for now. Try again in a minute.`;
    case 'network':
      return `Could not reach ${name}. Check the connection.`;
    case 'bad_response':
      return `${name} answered something that could not be read.`;
    case 'aborted':
      return 'Request cancelled.';
    case 'audio_unsupported':
      return `${name} cannot take audio with this model.`;
    default:
      return `${name} request failed.`;
  }
}

export function throwIfAborted(signal: AbortSignal | undefined, provider: ProviderId): void {
  if (signal?.aborted) throw new AiError('aborted', defaultMessage('aborted', provider), undefined, provider);
}

/** Trimmed key, or invalid_key before any request is made. */
export function requireKey(key: string, provider: ProviderId): string {
  const trimmed = (key ?? '').trim();
  if (!trimmed) throw new AiError('invalid_key', `No ${PROVIDER_NAMES[provider]} API key on this device.`, undefined, provider);
  // A header value with spaces or control characters makes fetch throw a TypeError, which would
  // otherwise be reported as "no network".
  if (/[^\x21-\x7e]/.test(trimmed)) throw new AiError('invalid_key', 'The API key contains characters a key cannot have.', undefined, provider);
  return trimmed;
}

function transportError(err: unknown, signal: AbortSignal | undefined, provider: ProviderId): AiError {
  if (err instanceof AiError) return err;
  if (signal?.aborted || isAbortError(err)) return new AiError('aborted', defaultMessage('aborted', provider), undefined, provider);
  return new AiError('network', defaultMessage('network', provider), undefined, provider);
}

export async function send(url: string, init: RequestInit, signal: AbortSignal | undefined, provider: ProviderId): Promise<Response> {
  try {
    return await fetch(url, signal ? { ...init, signal } : init);
  } catch (err) {
    throw transportError(err, signal, provider);
  }
}

export async function readBody(res: Response, signal: AbortSignal | undefined, provider: ProviderId): Promise<string> {
  try {
    return await res.text();
  } catch (err) {
    const error = transportError(err, signal, provider);
    // For an error status, the status alone still says what went wrong.
    if (error.code === 'aborted' || res.ok) throw error;
    return '';
  }
}

/** Anything that escaped (a bug, an unreadable blob) still reaches the UI as an AiError. */
export function toAiError(err: unknown, signal: AbortSignal | undefined, key: string, provider: ProviderId): AiError {
  if (err instanceof AiError) return err;
  if (signal?.aborted || isAbortError(err)) return new AiError('aborted', defaultMessage('aborted', provider), undefined, provider);
  const message = err instanceof Error && err.message ? err.message : defaultMessage('unknown', provider);
  return new AiError('unknown', redact(message, key), undefined, provider);
}

/** `error.message` of an API error body ('' when there is none). Handles Google's array envelope too. */
export function apiMessageOf(body: string): string {
  try {
    const parsed: unknown = JSON.parse(body);
    const envelope: unknown = Array.isArray(parsed) ? parsed[0] : parsed;
    if (isRecord(envelope) && isRecord(envelope.error) && typeof envelope.error.message === 'string') return envelope.error.message;
  } catch {
    // Not JSON (proxy pages, empty bodies): no API message.
  }
  return '';
}

/** `error.code` / `error.type` strings of an API error body, joined for matching. */
export function apiCodeOf(body: string): string {
  try {
    const parsed: unknown = JSON.parse(body);
    const error = isRecord(parsed) ? parsed.error : undefined;
    if (isRecord(error)) return [error.code, error.type, error.status].filter((v): v is string => typeof v === 'string').join(' ');
  } catch {
    // No structured code.
  }
  return '';
}

export function parseJson(text: string, provider: ProviderId): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new AiError('bad_response', `${PROVIDER_NAMES[provider]} sent a response that is not JSON.`, undefined, provider);
  }
}

export type PostContext = {
  provider: ProviderId;
  signal: AbortSignal | undefined;
  /** Builds the AiError for a failed status. */
  fail: (status: number, body: string) => AiError;
};

/**
 * Sends `init` and returns the parsed JSON of a 2xx answer. When `retry` returns a replacement
 * init for a failed status, that is sent once more (e.g. the same call without a refused field).
 */
export async function requestJson(
  url: string,
  init: RequestInit,
  ctx: PostContext,
  retry?: (status: number, body: string) => RequestInit | undefined,
): Promise<unknown> {
  let current = init;
  for (let attempt = 1; ; attempt++) {
    throwIfAborted(ctx.signal, ctx.provider);
    const res = await send(url, current, ctx.signal, ctx.provider);
    const text = await readBody(res, ctx.signal, ctx.provider);
    if (res.ok) return parseJson(text, ctx.provider);
    const next = attempt === 1 ? retry?.(res.status, text) : undefined;
    if (next) {
      current = next;
      continue;
    }
    throw ctx.fail(res.status, text);
  }
}

/** Failure with the server's message when it sent one, otherwise a default for the code. */
export function failWith(code: AiErrorCode, status: number, body: string, key: string, provider: ProviderId, model?: string): AiError {
  const fallback = code === 'unknown' ? `${PROVIDER_NAMES[provider]} request failed (HTTP ${status}).` : defaultMessage(code, provider, model);
  // Only a generic failure shows the server's words; for known codes our own sentence is clearer.
  const message = code === 'unknown' ? apiMessageOf(body) || fallback : fallback;
  return new AiError(code, redact(message, key), status, provider);
}

// ---------------------------------------------------------------- schema helpers

/** JsonSchema → plain JSON Schema: nullable becomes a type array, Gemini-only hints are dropped. */
export function toPlainSchema(schema: JsonSchema): Record<string, unknown> {
  const out: Record<string, unknown> = { type: schema.nullable ? [schema.type, 'null'] : schema.type };
  if (schema.description !== undefined) out.description = schema.description;
  if (schema.enum) out.enum = schema.nullable ? [...schema.enum, null] : [...schema.enum];
  if (schema.properties) out.properties = Object.fromEntries(Object.entries(schema.properties).map(([k, v]) => [k, toPlainSchema(v)]));
  if (schema.items) out.items = toPlainSchema(schema.items);
  if (schema.required) out.required = [...schema.required];
  return out;
}

/** For providers without a native schema mode: the schema rides along in the system prompt. */
export function withSchemaInstruction(system: string, schema: JsonSchema): string {
  const instruction = `Reply with only a JSON object matching this JSON Schema: ${JSON.stringify(toPlainSchema(schema))}`;
  return system ? `${system}\n\n${instruction}` : instruction;
}

/** Tool arguments the model sent as JSON text; anything unreadable becomes {}. */
export function parseArgs(text: unknown): Record<string, unknown> {
  if (typeof text !== 'string') return isRecord(text) ? text : {};
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function base64ToBlob(base64: string, type: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type });
}

// ---------------------------------------------------------------- streaming

/** One server-sent event: its `event:` name ('' when none) and its `data:` lines joined. */
export type SseEvent = { event: string; data: string };

/** Splits SSE text into events; returns the events and what is left of an unfinished one. */
export function splitSse(buffer: string): { events: SseEvent[]; rest: string } {
  const events: SseEvent[] = [];
  const blocks = buffer.replace(/\r\n?/g, '\n').split('\n\n');
  const rest = blocks.pop() ?? '';
  for (const block of blocks) {
    let event = '';
    const data: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
    if (data.length) events.push({ event, data: data.join('\n') });
  }
  return { events, rest };
}

/**
 * Like requestJson, for a streamed answer: a failed status is handled the same way (with the same
 * one retry); a 2xx body is read as server-sent events, each handed to `onEvent` as it arrives.
 */
export async function requestStream(
  url: string,
  init: RequestInit,
  ctx: PostContext,
  onEvent: (e: SseEvent) => void,
  retry?: (status: number, body: string) => RequestInit | undefined,
): Promise<void> {
  let current = init;
  for (let attempt = 1; ; attempt++) {
    throwIfAborted(ctx.signal, ctx.provider);
    const res = await send(url, current, ctx.signal, ctx.provider);
    if (!res.ok) {
      const text = await readBody(res, ctx.signal, ctx.provider);
      const next = attempt === 1 ? retry?.(res.status, text) : undefined;
      if (next) {
        current = next;
        continue;
      }
      throw ctx.fail(res.status, text);
    }
    let buffer = '';
    const feed = (chunk: string, end: boolean) => {
      const { events, rest } = splitSse(buffer + chunk + (end ? '\n\n' : ''));
      buffer = rest;
      for (const e of events) onEvent(e);
    };
    try {
      const reader = res.body?.getReader();
      if (!reader) {
        feed(await res.text(), true);
        return;
      }
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        feed(decoder.decode(value, { stream: true }), false);
      }
      feed(decoder.decode(), true);
      return;
    } catch (err) {
      if (err instanceof AiError) throw err;
      throw transportError(err, ctx.signal, ctx.provider);
    }
  }
}
