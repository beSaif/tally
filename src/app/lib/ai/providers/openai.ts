/**
 * OpenAI adapter (Chat Completions + audio transcriptions). Translates the provider-neutral
 * contract to OpenAI's wire format; the key travels in the Authorization header only.
 */
import type { AiErrorCode, CallOptions, ChatMessage, GenerateRequest, GenerateResult, KeyCheck, Part, ProviderAdapter, ToolCall } from '../types';
import { AiError } from '../types';
import {
  apiCodeOf,
  apiMessageOf,
  base64ToBlob,
  failWith,
  isRecord,
  parseArgs,
  parseJson,
  readBody,
  requireKey,
  requestJson,
  requestStream,
  send,
  throwIfAborted,
  toAiError,
  toPlainSchema,
  withSchemaInstruction,
  type PostContext,
} from './http';

export const OPENAI_API_BASE = 'https://api.openai.com/v1';
const PROVIDER = 'openai';
const TRANSCRIBE_MODEL = 'gpt-4o-mini-transcribe';
const TRANSCRIBE_FALLBACK = 'whisper-1';

type Json = Record<string, unknown>;

function codeForStatus(status: number, body: string): AiErrorCode {
  if (status === 401 || status === 403) return 'invalid_key';
  if (status === 404 || /model_not_found/.test(apiCodeOf(body))) return 'model_not_found';
  if (status === 429) return 'quota';
  return 'unknown';
}

function ctxFor(key: string, model: string, signal: AbortSignal | undefined): PostContext {
  return { provider: PROVIDER, signal, fail: (status, body) => failWith(codeForStatus(status, body), status, body, key, PROVIDER, model) };
}

function authHeaders(key: string): Record<string, string> {
  return { Authorization: `Bearer ${key}` };
}

function acceptsAudio(model: string): boolean {
  return /audio/i.test(model);
}

// ---------------------------------------------------------------- request building

function userContent(parts: Part[], model: string): Json[] {
  return parts.map((part): Json => {
    if (part.kind === 'text') return { type: 'text', text: part.text };
    if (part.kind === 'image') return { type: 'image_url', image_url: { url: `data:${part.mimeType};base64,${part.data}` } };
    if (!acceptsAudio(model)) throw new AiError('audio_unsupported', `${model} cannot take audio.`, undefined, PROVIDER);
    return { type: 'input_audio', input_audio: { data: part.data, format: 'wav' } };
  });
}

function assistantMessage(msg: Extract<ChatMessage, { role: 'assistant' }>): Json {
  const out: Json = { role: 'assistant', content: msg.text || null };
  if (msg.toolCalls.length) {
    out.tool_calls = msg.toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } }));
  }
  return out;
}

export function toMessages(req: GenerateRequest, model: string): Json[] {
  const system = req.json ? withSchemaInstruction(req.system, req.json.schema) : req.system;
  const out: Json[] = system ? [{ role: 'system', content: system }] : [];
  for (const msg of req.messages) {
    if (msg.role === 'user') out.push({ role: 'user', content: userContent(msg.parts, model) });
    else if (msg.role === 'assistant') out.push(assistantMessage(msg));
    else for (const r of msg.results) out.push({ role: 'tool', tool_call_id: r.id, content: r.content });
  }
  return out;
}

function buildBody(model: string, req: GenerateRequest, withTemperature: boolean): Json {
  const body: Json = { model, messages: toMessages(req, model) };
  if (withTemperature && req.temperature !== undefined) body.temperature = req.temperature;
  if (req.maxTokens !== undefined) body.max_completion_tokens = req.maxTokens;
  if (req.json) body.response_format = { type: 'json_object' };
  if (req.tools?.length) {
    body.tools = req.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: toPlainSchema(t.parameters) } }));
    // With parallel calls on, models occasionally write the multi_tool_use wrapper into the answer text instead of calling.
    body.parallel_tool_calls = false;
  }
  return body;
}

// ---------------------------------------------------------------- response parsing

const LEAKED_TOOL_SYNTAX = /to=(?:functions\.|multi_tool_use)|"recipient_name"\s*:\s*"functions\./;

function readAnswer(data: unknown): GenerateResult {
  const choices: unknown[] = isRecord(data) && Array.isArray(data.choices) ? data.choices : [];
  const first = choices[0];
  const message = isRecord(first) && isRecord(first.message) ? first.message : {};
  const text = typeof message.content === 'string' ? message.content : '';
  const toolCalls: ToolCall[] = [];
  for (const raw of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
    if (!isRecord(raw) || !isRecord(raw.function) || typeof raw.function.name !== 'string') continue;
    toolCalls.push({ id: typeof raw.id === 'string' ? raw.id : `${raw.function.name}-${toolCalls.length}`, name: raw.function.name, args: parseArgs(raw.function.arguments) });
  }
  if (!text.trim() && toolCalls.length === 0) {
    const finish = isRecord(first) && typeof first.finish_reason === 'string' && first.finish_reason !== 'stop' ? first.finish_reason : '';
    const refusal = typeof message.refusal === 'string' && message.refusal ? ` (${message.refusal})` : '';
    throw new AiError('bad_response', finish ? `OpenAI returned no text (${finish}).` : `OpenAI returned an empty answer${refusal}.`, undefined, PROVIDER);
  }
  // A known glitch: the model writes its tool-call wrapper as the answer. Never show that; let the caller try again or fall back.
  if (!toolCalls.length && LEAKED_TOOL_SYNTAX.test(text)) throw new AiError('bad_response', 'OpenAI returned a garbled tool call.', undefined, PROVIDER);
  return { text, toolCalls };
}

/**
 * Builds the Chat Completions answer from its streamed chunks: content deltas are passed on as
 * they come; tool calls arrive in pieces keyed by index and are put together.
 */
export function streamedMessage(onText: (delta: string) => void): { push: (data: string) => void; result: () => unknown } {
  let content = '';
  let finish: unknown;
  let refusal = '';
  const calls: Array<{ id?: string; name: string; args: string }> = [];
  return {
    push(data) {
      if (data.trim() === '[DONE]') return;
      const chunk = parseJson(data, PROVIDER);
      if (isRecord(chunk) && isRecord(chunk.error)) throw new AiError('unknown', typeof chunk.error.message === 'string' ? chunk.error.message : 'OpenAI stream failed.', undefined, PROVIDER);
      const choice = isRecord(chunk) && Array.isArray(chunk.choices) && isRecord(chunk.choices[0]) ? chunk.choices[0] : null;
      if (!choice) return;
      if (choice.finish_reason) finish = choice.finish_reason;
      const delta = isRecord(choice.delta) ? choice.delta : {};
      if (typeof delta.content === 'string' && delta.content) {
        content += delta.content;
        onText(delta.content);
      }
      if (typeof delta.refusal === 'string') refusal += delta.refusal;
      for (const raw of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
        if (!isRecord(raw)) continue;
        const i = typeof raw.index === 'number' ? raw.index : calls.length;
        const call = (calls[i] ??= { name: '', args: '' });
        if (typeof raw.id === 'string') call.id = raw.id;
        const fn = isRecord(raw.function) ? raw.function : {};
        if (typeof fn.name === 'string') call.name += fn.name;
        if (typeof fn.arguments === 'string') call.args += fn.arguments;
      }
    },
    result() {
      const tool_calls = calls.filter(Boolean).map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.args } }));
      return { choices: [{ message: { content, ...(refusal ? { refusal } : {}), ...(tool_calls.length ? { tool_calls } : {}) }, finish_reason: finish }] };
    },
  };
}

/** Reasoning models reject temperature (and others reject unknown params); say so once, then drop it. */
function refusesTemperature(status: number, body: string): boolean {
  return status === 400 && /temperature|unsupported_value|Unsupported parameter/i.test(apiMessageOf(body) || body);
}

// ---------------------------------------------------------------- listing

const WANTED_MODELS = /^(gpt-|o\d|chatgpt-)/;
const EXCLUDED_MODELS = /embedding|tts|whisper|transcribe|realtime|image|dall-e|moderation|search|audio/;

export function selectModels(data: unknown): string[] {
  const list: unknown[] = isRecord(data) && Array.isArray(data.data) ? data.data : [];
  const found: Array<{ id: string; created: number }> = [];
  for (const m of list) {
    if (!isRecord(m) || typeof m.id !== 'string') continue;
    if (WANTED_MODELS.test(m.id) && !EXCLUDED_MODELS.test(m.id)) found.push({ id: m.id, created: typeof m.created === 'number' ? m.created : 0 });
  }
  return found.sort((a, b) => b.created - a.created).map((m) => m.id);
}

// ---------------------------------------------------------------- adapter

/** Models that refused `temperature` once (newer reasoning models do): later calls leave it out instead of paying for a failed request. */
const noTemperature = new Set<string>();

export const openaiAdapter: ProviderAdapter = {
  id: PROVIDER,

  acceptsAudio,

  async generate(model, apiKey, req, opts: CallOptions = {}) {
    const { signal } = opts;
    try {
      throwIfAborted(signal, PROVIDER);
      const key = requireKey(apiKey, PROVIDER);
      const stream = Boolean(opts.onText) && !req.json;
      const init = (withTemperature: boolean): RequestInit => ({
        method: 'POST',
        headers: { ...authHeaders(key), 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...buildBody(model, req, withTemperature), ...(stream ? { stream: true } : {}) }),
      });
      const retry = (status: number, body: string): RequestInit | undefined => {
        if (req.temperature === undefined || noTemperature.has(model) || !refusesTemperature(status, body)) return undefined;
        noTemperature.add(model);
        return init(false);
      };
      const ctx = ctxFor(key, model, signal);
      if (!stream) return readAnswer(await requestJson(`${OPENAI_API_BASE}/chat/completions`, init(!noTemperature.has(model)), ctx, retry));
      const acc = streamedMessage(opts.onText ?? (() => {}));
      await requestStream(`${OPENAI_API_BASE}/chat/completions`, init(!noTemperature.has(model)), ctx, (e) => acc.push(e.data), retry);
      return readAnswer(acc.result());
    } catch (err) {
      throw toAiError(err, signal, apiKey, PROVIDER);
    }
  },

  async checkKey(model, apiKey, opts: CallOptions = {}): Promise<KeyCheck> {
    const { signal } = opts;
    const id = (model ?? '').trim();
    try {
      throwIfAborted(signal, PROVIDER);
      const key = requireKey(apiKey, PROVIDER);
      const res = await send(`${OPENAI_API_BASE}/models/${encodeURIComponent(id)}`, { method: 'GET', headers: authHeaders(key) }, signal, PROVIDER);
      const body = await readBody(res, signal, PROVIDER);
      if (!res.ok) throw ctxFor(key, id, signal).fail(res.status, body);
      return { ok: true, model: id };
    } catch (err) {
      const error = toAiError(err, signal, apiKey, PROVIDER);
      if (error.code === 'aborted') throw error;
      return { ok: false, code: error.code, message: error.message };
    }
  },

  async listModels(apiKey, opts: CallOptions = {}) {
    const { signal } = opts;
    try {
      throwIfAborted(signal, PROVIDER);
      const key = requireKey(apiKey, PROVIDER);
      const res = await send(`${OPENAI_API_BASE}/models`, { method: 'GET', headers: authHeaders(key) }, signal, PROVIDER);
      const body = await readBody(res, signal, PROVIDER);
      return res.ok ? selectModels(parseJson(body, PROVIDER)) : [];
    } catch (err) {
      const error = toAiError(err, signal, apiKey, PROVIDER);
      if (error.code === 'aborted') throw error;
      return [];
    }
  },

  async transcribe(apiKey, wavBase64, opts = {}) {
    const { signal, language } = opts;
    try {
      throwIfAborted(signal, PROVIDER);
      const key = requireKey(apiKey, PROVIDER);
      const init = (model: string): RequestInit => {
        // FormData sets its own multipart Content-Type (with boundary); do not add one.
        const form = new FormData();
        form.append('file', base64ToBlob(wavBase64, 'audio/wav'), 'recording.wav');
        form.append('model', model);
        if (language) form.append('language', language);
        return { method: 'POST', headers: authHeaders(key), body: form };
      };
      const retry = (status: number, body: string): RequestInit | undefined =>
        (status === 400 || status === 404) && /model/i.test(apiMessageOf(body) || body) ? init(TRANSCRIBE_FALLBACK) : undefined;
      const data = await requestJson(`${OPENAI_API_BASE}/audio/transcriptions`, init(TRANSCRIBE_MODEL), ctxFor(key, TRANSCRIBE_MODEL, signal), retry);
      const text = isRecord(data) && typeof data.text === 'string' ? data.text.trim() : '';
      if (!text) throw new AiError('bad_response', 'OpenAI returned an empty transcript.', undefined, PROVIDER);
      return text;
    } catch (err) {
      throw toAiError(err, signal, apiKey, PROVIDER);
    }
  },
};
