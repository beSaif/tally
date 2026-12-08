/**
 * Gemini adapter (generativelanguage v1beta, generateContent). Translates the provider-neutral
 * contract to Gemini's wire format; the key travels in the x-goog-api-key header only.
 */
import type { AiErrorCode, CallOptions, ChatMessage, GenerateRequest, GenerateResult, KeyCheck, Part, ProviderAdapter, ToolCall } from '../types';
import { AiError } from '../types';
import { DEFAULT_MODELS } from '../models';
import { apiMessageOf, failWith, isRecord, parseJson, readBody, redact, requireKey, requestJson, requestStream, send, throwIfAborted, toAiError, type PostContext } from './http';

export const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const PROVIDER = 'gemini';
const TRANSCRIBE_PROMPT = 'Transcribe this recording verbatim in the language spoken. Output only the words.';

type GeminiPart = Record<string, unknown>;
type GeminiContent = { role: 'user' | 'model'; parts: GeminiPart[] };

/** Settings may hold "models/gemini-2.5-flash" (the API's resource name); the URL wants the bare id. */
function bareModel(model: string): string {
  return (model ?? '').trim().replace(/^models\//, '');
}

function mentionsKeyProblem(body: string): boolean {
  return /API_KEY_INVALID|API key/i.test(body);
}

/** HTTP status (+ body) → error code; for the key check every 400 means a bad key. */
function codeForStatus(status: number, body: string, purpose: 'check' | 'generate'): AiErrorCode {
  if (status === 400) return purpose === 'check' || mentionsKeyProblem(body) ? 'invalid_key' : 'unknown';
  if (status === 401 || status === 403) return 'invalid_key';
  if (status === 404) return 'model_not_found';
  if (status === 429) return 'quota';
  return 'unknown';
}

function ctxFor(key: string, model: string, purpose: 'check' | 'generate', signal: AbortSignal | undefined): PostContext {
  return { provider: PROVIDER, signal, fail: (status, body) => failWith(codeForStatus(status, body, purpose), status, body, key, PROVIDER, model) };
}

function headersFor(key: string): Record<string, string> {
  return { 'x-goog-api-key': key, 'Content-Type': 'application/json' };
}

// ---------------------------------------------------------------- request building

function userPart(part: Part): GeminiPart {
  return part.kind === 'text' ? { text: part.text } : { inlineData: { mimeType: part.mimeType, data: part.data } };
}

function assistantParts(msg: Extract<ChatMessage, { role: 'assistant' }>): GeminiPart[] {
  // Gemini 3 needs the thoughtSignature on functionCall parts back, so replay what it sent.
  if (msg.native?.provider === 'gemini' && Array.isArray(msg.native.content)) return msg.native.content as GeminiPart[];
  const parts: GeminiPart[] = [];
  if (msg.text) parts.push({ text: msg.text });
  for (const call of msg.toolCalls) parts.push({ functionCall: { name: call.name, args: call.args } });
  return parts;
}

export function toContents(messages: ChatMessage[]): GeminiContent[] {
  const out: GeminiContent[] = [];
  for (const msg of messages) {
    if (msg.role === 'user') out.push({ role: 'user', parts: msg.parts.map(userPart) });
    else if (msg.role === 'assistant') out.push({ role: 'model', parts: assistantParts(msg) });
    else out.push({ role: 'user', parts: msg.results.map((r) => ({ functionResponse: { name: r.name, response: { content: r.content } } })) });
  }
  return out;
}

/** `thinkingOff`: ask for no thinking (budget 0); otherwise the model reasons as it sees fit. */
function buildBody(req: GenerateRequest, thinkingOff: boolean): Record<string, unknown> {
  const generationConfig: Record<string, unknown> = {};
  if (req.temperature !== undefined) generationConfig.temperature = req.temperature;
  // Thinking tokens count against maxOutputTokens: a cap sized for the answer would starve it.
  if (req.maxTokens !== undefined && thinkingOff) generationConfig.maxOutputTokens = req.maxTokens;
  if (req.json) {
    generationConfig.responseMimeType = 'application/json';
    generationConfig.responseSchema = req.json.schema;
  } else if (!req.tools?.length) {
    generationConfig.responseMimeType = 'text/plain';
  }
  if (thinkingOff) generationConfig.thinkingConfig = { thinkingBudget: 0 };
  const body: Record<string, unknown> = { contents: toContents(req.messages), generationConfig };
  if (req.system) body.systemInstruction = { parts: [{ text: req.system }] };
  if (req.tools?.length) {
    body.tools = [{ functionDeclarations: req.tools.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })) }];
  }
  return body;
}

// ---------------------------------------------------------------- response parsing

/** Text (thought parts skipped) and function calls of the first candidate; nothing usable → bad_response. */
function readAnswer(data: unknown): GenerateResult {
  const candidates: unknown[] = isRecord(data) && Array.isArray(data.candidates) ? data.candidates : [];
  const first = candidates[0];
  if (!isRecord(first)) {
    const feedback = isRecord(data) && isRecord(data.promptFeedback) ? data.promptFeedback : {};
    const reason = typeof feedback.blockReason === 'string' ? feedback.blockReason : '';
    throw new AiError('bad_response', reason ? `Gemini blocked the request (${reason}).` : 'Gemini returned no answer.', undefined, PROVIDER);
  }
  const parts: unknown[] = isRecord(first.content) && Array.isArray(first.content.parts) ? first.content.parts : [];
  let text = '';
  const toolCalls: ToolCall[] = [];
  for (const part of parts) {
    if (!isRecord(part)) continue;
    if (isRecord(part.functionCall) && typeof part.functionCall.name === 'string') {
      const call = part.functionCall;
      const name = call.name as string;
      toolCalls.push({ id: typeof call.id === 'string' ? call.id : `${name}-${toolCalls.length}`, name, args: isRecord(call.args) ? call.args : {} });
    } else if (part.thought !== true && typeof part.text === 'string') {
      text += part.text;
    }
  }
  if (!text.trim() && toolCalls.length === 0) {
    const finish = typeof first.finishReason === 'string' && first.finishReason !== 'STOP' ? first.finishReason : '';
    throw new AiError('bad_response', finish ? `Gemini returned no text (${finish}).` : 'Gemini returned an empty answer.', undefined, PROVIDER);
  }
  return { text, toolCalls, native: { provider: PROVIDER, content: parts } };
}

// ---------------------------------------------------------------- calls

async function generateContent(model: string, key: string, body: Record<string, unknown>, signal: AbortSignal | undefined, onText?: (delta: string) => void): Promise<GenerateResult> {
  const base = `${GEMINI_API_BASE}/models/${encodeURIComponent(bareModel(model))}`;
  const init = (b: Record<string, unknown>): RequestInit => ({ method: 'POST', headers: headersFor(key), body: JSON.stringify(b) });
  const config = isRecord(body.generationConfig) ? body.generationConfig : {};
  const retry = (status: number, text: string): RequestInit | undefined => {
    // Models that cannot turn thinking off, or that predate it, reject the field.
    if (status !== 400 || config.thinkingConfig === undefined || mentionsKeyProblem(text) || !/thinking/i.test(apiMessageOf(text) || text)) return undefined;
    const { thinkingConfig: _dropped, ...rest } = config;
    return init({ ...body, generationConfig: rest });
  };
  const ctx = ctxFor(key, model, 'generate', signal);
  if (!onText) return readAnswer(await requestJson(`${base}:generateContent`, init(body), ctx, retry));
  // Streamed: every chunk is a response of its own; its parts add up to the whole answer.
  const parts: unknown[] = [];
  let finishReason: unknown;
  let promptFeedback: unknown;
  await requestStream(
    `${base}:streamGenerateContent?alt=sse`,
    init(body),
    ctx,
    (e) => {
      const chunk = parseJson(e.data, PROVIDER);
      if (isRecord(chunk) && isRecord(chunk.error)) throw ctx.fail(Number(chunk.error.code) || 500, e.data);
      if (isRecord(chunk) && chunk.promptFeedback) promptFeedback = chunk.promptFeedback;
      const first = isRecord(chunk) && Array.isArray(chunk.candidates) && isRecord(chunk.candidates[0]) ? chunk.candidates[0] : null;
      if (!first) return;
      if (first.finishReason) finishReason = first.finishReason;
      const got: unknown[] = isRecord(first.content) && Array.isArray(first.content.parts) ? first.content.parts : [];
      for (const part of got) {
        parts.push(part);
        if (isRecord(part) && part.thought !== true && typeof part.text === 'string' && part.text) onText(part.text);
      }
    },
    retry,
  );
  if (!parts.length && finishReason === undefined) return readAnswer({ promptFeedback });
  return readAnswer({ candidates: [{ content: { role: 'model', parts }, finishReason }] });
}

/** An embedding-only model passes the GET but would fail every call; say so at setup time instead. */
function supportsGenerateContent(body: string): boolean {
  try {
    const parsed: unknown = JSON.parse(body);
    if (isRecord(parsed) && Array.isArray(parsed.supportedGenerationMethods)) return parsed.supportedGenerationMethods.includes('generateContent');
  } catch {
    // Unreadable body: the 200 alone says the key and the model are fine.
  }
  return true;
}

const EXCLUDED_MODELS = /embedding|tts|image|live|audio|imagen|aqa|robotics|computer-use/i;

/** Version number in "gemini-2.5-flash" → 2.5 (0 when absent), for newest-first ordering. */
function versionOf(id: string): number {
  const match = /^gemini-(\d+(?:\.\d+)?)/.exec(id);
  return match ? Number(match[1]) : 0;
}

export function selectModels(data: unknown): string[] {
  const models: unknown[] = isRecord(data) && Array.isArray(data.models) ? data.models : [];
  const ids: string[] = [];
  for (const m of models) {
    if (!isRecord(m) || typeof m.name !== 'string') continue;
    if (Array.isArray(m.supportedGenerationMethods) && !m.supportedGenerationMethods.includes('generateContent')) continue;
    const id = bareModel(m.name);
    if (id.startsWith('gemini-') && !EXCLUDED_MODELS.test(id)) ids.push(id);
  }
  return ids.sort((a, b) => versionOf(b) - versionOf(a) || (a < b ? -1 : a > b ? 1 : 0));
}

export const geminiAdapter: ProviderAdapter = {
  id: PROVIDER,

  acceptsAudio: () => true,

  async generate(model, apiKey, req, opts: CallOptions = {}) {
    const { signal } = opts;
    try {
      throwIfAborted(signal, PROVIDER);
      const key = requireKey(apiKey, PROVIDER);
      // Thinking is off unless asked for: the budget-0 field is the fast path.
      return await generateContent(model, key, buildBody(req, req.thinking !== 'on'), signal, req.json ? undefined : opts.onText);
    } catch (err) {
      throw toAiError(err, signal, apiKey, PROVIDER);
    }
  },

  async checkKey(model, apiKey, opts: CallOptions = {}): Promise<KeyCheck> {
    const { signal } = opts;
    const id = bareModel(model);
    try {
      throwIfAborted(signal, PROVIDER);
      const key = requireKey(apiKey, PROVIDER);
      const res = await send(`${GEMINI_API_BASE}/models/${encodeURIComponent(id)}`, { method: 'GET', headers: { 'x-goog-api-key': key } }, signal, PROVIDER);
      const body = await readBody(res, signal, PROVIDER);
      if (!res.ok) throw ctxFor(key, id, 'check', signal).fail(res.status, body);
      if (!supportsGenerateContent(body)) return { ok: false, code: 'model_not_found', message: redact(`${id} cannot generate content.`, key) };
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
      const res = await send(`${GEMINI_API_BASE}/models?pageSize=1000`, { method: 'GET', headers: { 'x-goog-api-key': key } }, signal, PROVIDER);
      const body = await readBody(res, signal, PROVIDER);
      return res.ok ? selectModels(parseJson(body, PROVIDER)) : [];
    } catch (err) {
      const error = toAiError(err, signal, apiKey, PROVIDER);
      if (error.code === 'aborted') throw error;
      return [];
    }
  },

  async transcribe(apiKey, wavBase64, opts = {}) {
    const { signal } = opts;
    try {
      throwIfAborted(signal, PROVIDER);
      const key = requireKey(apiKey, PROVIDER);
      const body = {
        contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'audio/wav', data: wavBase64 } }, { text: TRANSCRIBE_PROMPT }] }],
        generationConfig: { temperature: 0, responseMimeType: 'text/plain', thinkingConfig: { thinkingBudget: 0 } },
      };
      // transcribe() is not told a model; the default fast model takes audio.
      return (await generateContent(DEFAULT_MODELS.gemini.fast, key, body, signal)).text.trim();
    } catch (err) {
      throw toAiError(err, signal, apiKey, PROVIDER);
    }
  },
};
