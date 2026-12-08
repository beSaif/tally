/**
 * Anthropic adapter (Messages API, called straight from the browser). Translates the
 * provider-neutral contract to Anthropic's wire format; the key travels in x-api-key only.
 */
import type { AiErrorCode, CallOptions, ChatMessage, GenerateRequest, GenerateResult, KeyCheck, Part, ProviderAdapter, ToolCall } from '../types';
import { AiError } from '../types';
import {
  apiCodeOf,
  apiMessageOf,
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

export const ANTHROPIC_API_BASE = 'https://api.anthropic.com/v1';
const PROVIDER = 'anthropic';
const DEFAULT_MAX_TOKENS = 2048;

type Json = Record<string, unknown>;
type AnthropicMessage = { role: 'user' | 'assistant'; content: Json[] };

function codeForStatus(status: number, body: string): AiErrorCode {
  const type = apiCodeOf(body);
  if (status === 401 || status === 403 || /authentication_error|permission_error/.test(type)) return 'invalid_key';
  if (status === 404 || /not_found_error/.test(type)) return 'model_not_found';
  // 529 is "overloaded": like a rate limit, try again shortly.
  if (status === 429 || status === 529 || /overloaded_error|rate_limit_error/.test(type)) return 'quota';
  return 'unknown';
}

function ctxFor(key: string, model: string, signal: AbortSignal | undefined): PostContext {
  return { provider: PROVIDER, signal, fail: (status, body) => failWith(codeForStatus(status, body), status, body, key, PROVIDER, model) };
}

function headersFor(key: string): Record<string, string> {
  return {
    'x-api-key': key,
    'anthropic-version': '2023-06-01',
    // Without this, Anthropic refuses browser-origin requests.
    'anthropic-dangerous-direct-browser-access': 'true',
    'content-type': 'application/json',
  };
}

// ---------------------------------------------------------------- request building

function userBlock(part: Part): Json {
  if (part.kind === 'text') return { type: 'text', text: part.text };
  if (part.kind === 'image') return { type: 'image', source: { type: 'base64', media_type: part.mimeType, data: part.data } };
  throw new AiError('audio_unsupported', 'Anthropic models cannot take audio.', undefined, PROVIDER);
}

function assistantBlocks(msg: Extract<ChatMessage, { role: 'assistant' }>): Json[] {
  if (msg.native?.provider === 'anthropic' && Array.isArray(msg.native.content)) return msg.native.content as Json[];
  const blocks: Json[] = [];
  if (msg.text) blocks.push({ type: 'text', text: msg.text });
  for (const c of msg.toolCalls) blocks.push({ type: 'tool_use', id: c.id, name: c.name, input: c.args });
  return blocks;
}

/** Anthropic requires alternating roles, so consecutive turns of one role become one message. */
export function toMessages(messages: ChatMessage[]): AnthropicMessage[] {
  const out: AnthropicMessage[] = [];
  const push = (role: AnthropicMessage['role'], content: Json[]): void => {
    if (content.length === 0) return;
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(...content);
    else out.push({ role, content: [...content] });
  };
  for (const msg of messages) {
    if (msg.role === 'user') push('user', msg.parts.map(userBlock));
    else if (msg.role === 'assistant') push('assistant', assistantBlocks(msg));
    else push('user', msg.results.map((r) => ({ type: 'tool_result', tool_use_id: r.id, content: r.content })));
  }
  return out;
}

function buildBody(model: string, req: GenerateRequest, withTemperature: boolean): Json {
  const system = req.json ? withSchemaInstruction(req.system, req.json.schema) : req.system;
  const body: Json = { model, max_tokens: req.maxTokens ?? DEFAULT_MAX_TOKENS, messages: toMessages(req.messages) };
  if (system) body.system = system;
  if (withTemperature && req.temperature !== undefined) body.temperature = req.temperature;
  if (req.tools?.length) body.tools = req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: toPlainSchema(t.parameters) }));
  return body;
}

// ---------------------------------------------------------------- response parsing

function readAnswer(data: unknown): GenerateResult {
  const content: unknown[] = isRecord(data) && Array.isArray(data.content) ? data.content : [];
  let text = '';
  const toolCalls: ToolCall[] = [];
  for (const block of content) {
    if (!isRecord(block)) continue;
    if (block.type === 'text' && typeof block.text === 'string') text += block.text;
    else if (block.type === 'tool_use' && typeof block.name === 'string') {
      toolCalls.push({ id: typeof block.id === 'string' ? block.id : `${block.name}-${toolCalls.length}`, name: block.name, args: isRecord(block.input) ? block.input : {} });
    }
  }
  if (!text.trim() && toolCalls.length === 0) {
    const stop = isRecord(data) && typeof data.stop_reason === 'string' && data.stop_reason !== 'end_turn' ? data.stop_reason : '';
    throw new AiError('bad_response', stop ? `Anthropic returned no text (${stop}).` : 'Anthropic returned an empty answer.', undefined, PROVIDER);
  }
  return { text, toolCalls, native: { provider: PROVIDER, content } };
}

/**
 * Builds the Messages answer from its stream: content blocks open, grow by deltas (text, tool
 * input JSON, thinking and its signature) and close; text deltas are passed on as they come.
 */
export function streamedMessage(onText: (delta: string) => void, ctx: PostContext): { push: (data: string) => void; result: () => unknown } {
  const blocks: Json[] = [];
  const json: string[] = [];
  let stop: unknown;
  return {
    push(data) {
      const ev = parseJson(data, PROVIDER);
      if (!isRecord(ev)) return;
      if (ev.type === 'error') {
        const type = isRecord(ev.error) && typeof ev.error.type === 'string' ? ev.error.type : '';
        throw ctx.fail(/overloaded|rate_limit/.test(type) ? 529 : 500, JSON.stringify(ev));
      }
      const i = typeof ev.index === 'number' ? ev.index : -1;
      if (ev.type === 'content_block_start' && isRecord(ev.content_block) && i >= 0) {
        blocks[i] = { ...ev.content_block };
        json[i] = '';
      } else if (ev.type === 'content_block_delta' && isRecord(ev.delta) && blocks[i]) {
        const d = ev.delta;
        const b = blocks[i] as Json;
        if (d.type === 'text_delta' && typeof d.text === 'string') {
          b.text = `${typeof b.text === 'string' ? b.text : ''}${d.text}`;
          onText(d.text);
        } else if (d.type === 'input_json_delta' && typeof d.partial_json === 'string') json[i] = `${json[i] ?? ''}${d.partial_json}`;
        else if (d.type === 'thinking_delta' && typeof d.thinking === 'string') b.thinking = `${typeof b.thinking === 'string' ? b.thinking : ''}${d.thinking}`;
        else if (d.type === 'signature_delta' && typeof d.signature === 'string') b.signature = `${typeof b.signature === 'string' ? b.signature : ''}${d.signature}`;
      } else if (ev.type === 'content_block_stop' && blocks[i]?.type === 'tool_use') {
        (blocks[i] as Json).input = json[i] ? parseArgs(json[i]) : {};
      } else if (ev.type === 'message_delta' && isRecord(ev.delta) && ev.delta.stop_reason) {
        stop = ev.delta.stop_reason;
      }
    },
    result() {
      return { content: blocks.filter(Boolean), stop_reason: stop };
    },
  };
}

function refusesTemperature(status: number, body: string): boolean {
  return status === 400 && /temperature/i.test(apiMessageOf(body) || body);
}

// ---------------------------------------------------------------- adapter

/** Models that refused `temperature` once (newer reasoning models do): later calls leave it out instead of paying for a failed request. */
const noTemperature = new Set<string>();

export const anthropicAdapter: ProviderAdapter = {
  id: PROVIDER,

  acceptsAudio: () => false,

  async generate(model, apiKey, req, opts: CallOptions = {}) {
    const { signal } = opts;
    try {
      throwIfAborted(signal, PROVIDER);
      const key = requireKey(apiKey, PROVIDER);
      const stream = Boolean(opts.onText) && !req.json;
      const init = (withTemperature: boolean): RequestInit => ({
        method: 'POST',
        headers: headersFor(key),
        body: JSON.stringify({ ...buildBody(model, req, withTemperature), ...(stream ? { stream: true } : {}) }),
      });
      const retry = (status: number, body: string): RequestInit | undefined => {
        if (req.temperature === undefined || noTemperature.has(model) || !refusesTemperature(status, body)) return undefined;
        noTemperature.add(model);
        return init(false);
      };
      const ctx = ctxFor(key, model, signal);
      if (!stream) return readAnswer(await requestJson(`${ANTHROPIC_API_BASE}/messages`, init(!noTemperature.has(model)), ctx, retry));
      const acc = streamedMessage(opts.onText ?? (() => {}), ctx);
      await requestStream(`${ANTHROPIC_API_BASE}/messages`, init(!noTemperature.has(model)), ctx, (e) => acc.push(e.data), retry);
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
      const res = await send(`${ANTHROPIC_API_BASE}/models/${encodeURIComponent(id)}`, { method: 'GET', headers: headersFor(key) }, signal, PROVIDER);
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
      const res = await send(`${ANTHROPIC_API_BASE}/models?limit=100`, { method: 'GET', headers: headersFor(key) }, signal, PROVIDER);
      const body = await readBody(res, signal, PROVIDER);
      if (!res.ok) return [];
      const data = parseJson(body, PROVIDER);
      const list: unknown[] = isRecord(data) && Array.isArray(data.data) ? data.data : [];
      return list.flatMap((m) => (isRecord(m) && typeof m.id === 'string' ? [m.id] : []));
    } catch (err) {
      const error = toAiError(err, signal, apiKey, PROVIDER);
      if (error.code === 'aborted') throw error;
      return [];
    }
  },
};
