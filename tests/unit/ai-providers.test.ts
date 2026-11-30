import { afterEach, describe, expect, it, vi } from 'vitest';
import { anthropicAdapter } from '@app/lib/ai/providers/anthropic';
import { geminiAdapter } from '@app/lib/ai/providers/gemini';
import { openaiAdapter } from '@app/lib/ai/providers/openai';
import { generate, listModels, canTranscribe, acceptsAudio } from '@app/lib/ai/client';
import { AiError, type ChatMessage, type GenerateRequest, type JsonSchema, type ProviderAdapter } from '@app/lib/ai/types';

const G_KEY = 'AIzaSyTEST_key-0123456789abcdefghijklm';
const O_KEY = 'sk-proj-TESTKEY0123456789abcdefghij';
const A_KEY = 'sk-ant-api03-TESTKEY0123456789abcdef';

type Call = { url: string; init: RequestInit };

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

/** Stubs fetch with queued answers; returns the recorded calls. */
function stubFetch(...answers: Array<Response | Error>): Call[] {
  const calls: Call[] = [];
  const queue = [...answers];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const next = queue.length > 1 ? queue.shift() : queue[0];
      if (next instanceof Error) throw next;
      return (next as Response).clone();
    }),
  );
  return calls;
}

const body = (call: Call | undefined): Record<string, any> => JSON.parse(String(call?.init.body));
const headers = (call: Call | undefined): Record<string, string> => (call?.init.headers ?? {}) as Record<string, string>;

async function failure(promise: Promise<unknown>): Promise<AiError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(AiError);
    return err as AiError;
  }
  throw new Error('expected a rejection');
}

afterEach(() => vi.unstubAllGlobals());

const SCHEMA: JsonSchema = {
  type: 'object',
  properties: { note: { type: 'string', nullable: true }, n: { type: 'number' } },
  required: ['n'],
  propertyOrdering: ['n', 'note'],
};
const TOOL = { name: 'lookup', description: 'Find things', parameters: SCHEMA };
const PNG = { kind: 'image' as const, mimeType: 'image/png', data: 'QUJD' };
const REQ: GenerateRequest = { system: 'Be brief.', messages: [{ role: 'user', parts: [{ kind: 'text', text: 'hi' }, PNG] }] };

const ADAPTERS: Array<[string, ProviderAdapter, string]> = [
  ['gemini', geminiAdapter, G_KEY],
  ['openai', openaiAdapter, O_KEY],
  ['anthropic', anthropicAdapter, A_KEY],
];

describe.each(ADAPTERS)('%s common behaviour', (id, adapter, key) => {
  const okAnswer = (): Response =>
    jsonResponse(
      id === 'gemini'
        ? { candidates: [{ content: { parts: [{ text: 'ok' }] } }] }
        : id === 'openai'
          ? { choices: [{ message: { content: 'ok' } }] }
          : { content: [{ type: 'text', text: 'ok' }] },
    );

  it('maps statuses to codes with a one-line provider message', async () => {
    const cases: Array<[number, string]> = [
      [401, 'invalid_key'],
      [403, 'invalid_key'],
      [404, 'model_not_found'],
      [429, 'quota'],
      [500, 'unknown'],
    ];
    for (const [status, code] of cases) {
      stubFetch(jsonResponse({ error: { message: `nope\nline two ${key}` } }, status));
      const err = await failure(adapter.generate('m', key, REQ));
      expect(err.code).toBe(code);
      expect(err.provider).toBe(id);
      expect(err.status).toBe(status);
      expect(err.message).not.toContain(key);
      expect(err.message).not.toContain('\n');
      expect(err.message.length).toBeLessThanOrEqual(300);
    }
  });

  it('redacts the key from server text on unknown errors', async () => {
    stubFetch(jsonResponse({ error: { message: `bad request with ${key} inside` } }, 500));
    const err = await failure(adapter.generate('m', key, REQ));
    expect(err.message).toContain('[key]');
    expect(err.message).not.toContain(key);
  });

  it('maps a fetch failure to network and an abort to aborted', async () => {
    stubFetch(new TypeError('Failed to fetch'));
    expect((await failure(adapter.generate('m', key, REQ))).code).toBe('network');

    const abort = new DOMException('stop', 'AbortError');
    stubFetch(abort);
    expect((await failure(adapter.generate('m', key, REQ, { signal: new AbortController().signal }))).code).toBe('aborted');

    const ctrl = new AbortController();
    ctrl.abort();
    const calls = stubFetch(okAnswer());
    expect((await failure(adapter.generate('m', key, REQ, { signal: ctrl.signal }))).code).toBe('aborted');
    expect(calls).toHaveLength(0);
  });

  it('checkKey reports failures without throwing, and rethrows aborts', async () => {
    stubFetch(jsonResponse({ error: { message: 'x' } }, 401));
    expect(await adapter.checkKey('m', key)).toMatchObject({ ok: false, code: 'invalid_key' });
    stubFetch(new TypeError('offline'));
    expect(await adapter.checkKey('m', key)).toMatchObject({ ok: false, code: 'network' });
    stubFetch(jsonResponse({ id: 'm' }));
    expect(await adapter.checkKey('m', key)).toEqual({ ok: true, model: 'm' });
    const ctrl = new AbortController();
    ctrl.abort();
    expect((await failure(adapter.checkKey('m', key, { signal: ctrl.signal }))).code).toBe('aborted');
  });

  it('listModels returns [] on failure', async () => {
    stubFetch(jsonResponse({}, 500));
    expect(await adapter.listModels(key)).toEqual([]);
    stubFetch(new TypeError('offline'));
    expect(await adapter.listModels(key)).toEqual([]);
  });

  it('refuses a key with unusable characters before any request', async () => {
    const calls = stubFetch(okAnswer());
    expect((await failure(adapter.generate('m', 'bad key\n', REQ))).code).toBe('invalid_key');
    expect((await failure(adapter.generate('m', '  ', REQ))).code).toBe('invalid_key');
    expect(calls).toHaveLength(0);
  });
});

describe('gemini', () => {
  const URL = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent';

  it('builds text, image, schema and thinking-off request', async () => {
    const calls = stubFetch(jsonResponse({ candidates: [{ content: { parts: [{ text: 'a' }, { text: 'hidden', thought: true }, { text: 'b' }] } }] }));
    const res = await geminiAdapter.generate('models/gemini-2.5-flash', G_KEY, { ...REQ, temperature: 0.2, maxTokens: 50, json: { schema: SCHEMA } });
    expect(res.text).toBe('ab');
    expect(calls[0]?.url).toBe(URL);
    expect(headers(calls[0])['x-goog-api-key']).toBe(G_KEY);
    expect(calls[0]?.url).not.toContain(G_KEY);
    expect(body(calls[0])).toEqual({
      systemInstruction: { parts: [{ text: 'Be brief.' }] },
      contents: [{ role: 'user', parts: [{ text: 'hi' }, { inlineData: { mimeType: 'image/png', data: 'QUJD' } }] }],
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: 50,
        responseMimeType: 'application/json',
        responseSchema: SCHEMA,
        thinkingConfig: { thinkingBudget: 0 },
      },
    });
  });

  it('uses text/plain without json or tools, omits it with tools, and honours thinking on', async () => {
    const calls = stubFetch(jsonResponse({ candidates: [{ content: { parts: [{ text: 'x' }] } }] }));
    await geminiAdapter.generate('gemini-2.5-flash', G_KEY, REQ);
    expect(body(calls[0]).generationConfig.responseMimeType).toBe('text/plain');
    await geminiAdapter.generate('gemini-2.5-flash', G_KEY, { ...REQ, tools: [TOOL], thinking: 'on' });
    const config = body(calls[1]).generationConfig;
    expect(config.responseMimeType).toBeUndefined();
    expect(config.thinkingConfig).toBeUndefined();
    expect(body(calls[1]).tools).toEqual([{ functionDeclarations: [{ name: 'lookup', description: 'Find things', parameters: SCHEMA }] }]);
  });

  it('parses function calls and replays native content with tool results', async () => {
    const parts = [{ functionCall: { name: 'lookup', args: { n: 1 } }, thoughtSignature: 'sig' }, { functionCall: { name: 'other', args: {}, id: 'fc9' } }];
    const calls = stubFetch(jsonResponse({ candidates: [{ content: { parts } }] }));
    const res = await geminiAdapter.generate('gemini-3-pro', G_KEY, { ...REQ, tools: [TOOL] });
    expect(res.text).toBe('');
    expect(res.toolCalls).toEqual([
      { id: 'lookup-0', name: 'lookup', args: { n: 1 } },
      { id: 'fc9', name: 'other', args: {} },
    ]);
    expect(res.native).toEqual({ provider: 'gemini', content: parts });

    const next: ChatMessage[] = [
      ...REQ.messages,
      { role: 'assistant', text: res.text, toolCalls: res.toolCalls, native: res.native },
      { role: 'tool', results: [{ id: 'lookup-0', name: 'lookup', content: '{"found":2}' }] },
    ];
    await geminiAdapter.generate('gemini-3-pro', G_KEY, { ...REQ, messages: next, tools: [TOOL] });
    const contents = body(calls[1]).contents;
    expect(contents[1]).toEqual({ role: 'model', parts });
    expect(contents[2]).toEqual({ role: 'user', parts: [{ functionResponse: { name: 'lookup', response: { content: '{"found":2}' } } }] });
  });

  it('rebuilds functionCall parts when the native content came from another provider', async () => {
    const calls = stubFetch(jsonResponse({ candidates: [{ content: { parts: [{ text: 'k' }] } }] }));
    await geminiAdapter.generate('gemini-2.5-flash', G_KEY, {
      ...REQ,
      messages: [{ role: 'assistant', text: 'hm', toolCalls: [{ id: 'c1', name: 'lookup', args: { n: 2 } }], native: { provider: 'anthropic', content: [] } }],
    });
    expect(body(calls[0]).contents[0]).toEqual({ role: 'model', parts: [{ text: 'hm' }, { functionCall: { name: 'lookup', args: { n: 2 } } }] });
  });

  it('retries once without thinkingConfig when the model refuses it', async () => {
    const calls = stubFetch(
      jsonResponse({ error: { message: 'Thinking budget is not supported for this model' } }, 400),
      jsonResponse({ candidates: [{ content: { parts: [{ text: 'fine' }] } }] }),
    );
    expect((await geminiAdapter.generate('gemini-2.5-flash', G_KEY, REQ)).text).toBe('fine');
    expect(calls).toHaveLength(2);
    expect(body(calls[0]).generationConfig.thinkingConfig).toBeDefined();
    expect(body(calls[1]).generationConfig.thinkingConfig).toBeUndefined();
  });

  it('does not retry an unrelated 400, and treats a key complaint as invalid_key', async () => {
    const calls = stubFetch(jsonResponse({ error: { message: 'Bad schema' } }, 400));
    expect((await failure(geminiAdapter.generate('gemini-2.5-flash', G_KEY, REQ))).code).toBe('unknown');
    expect(calls).toHaveLength(1);
    stubFetch(jsonResponse({ error: { message: 'API key not valid. Please pass a valid API key.' } }, 400));
    expect((await failure(geminiAdapter.generate('gemini-2.5-flash', G_KEY, REQ))).code).toBe('invalid_key');
  });

  it('reports blocked, empty and unreadable answers as bad_response', async () => {
    stubFetch(jsonResponse({ promptFeedback: { blockReason: 'SAFETY' } }));
    expect((await failure(geminiAdapter.generate('gemini-2.5-flash', G_KEY, REQ))).message).toBe('Gemini blocked the request (SAFETY).');
    stubFetch(jsonResponse({ candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: ' ' }] } }] }));
    expect((await failure(geminiAdapter.generate('gemini-2.5-flash', G_KEY, REQ))).message).toBe('Gemini returned no text (MAX_TOKENS).');
    stubFetch(jsonResponse({ candidates: [{ content: { parts: [] } }] }));
    expect((await failure(geminiAdapter.generate('gemini-2.5-flash', G_KEY, REQ))).code).toBe('bad_response');
    stubFetch(new Response('<html>', { status: 200 }));
    expect((await failure(geminiAdapter.generate('gemini-2.5-flash', G_KEY, REQ))).code).toBe('bad_response');
  });

  it('checkKey: GETs the model, maps every 400 to invalid_key, rejects non-generating models', async () => {
    const calls = stubFetch(jsonResponse({ supportedGenerationMethods: ['generateContent'] }));
    expect(await geminiAdapter.checkKey('models/gemini-2.5-flash', G_KEY)).toEqual({ ok: true, model: 'gemini-2.5-flash' });
    expect(calls[0]?.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash');
    expect(calls[0]?.init.method).toBe('GET');
    stubFetch(jsonResponse({ error: { message: 'whatever' } }, 400));
    expect(await geminiAdapter.checkKey('gemini-2.5-flash', G_KEY)).toMatchObject({ ok: false, code: 'invalid_key' });
    stubFetch(jsonResponse({ supportedGenerationMethods: ['embedContent'] }));
    expect(await geminiAdapter.checkKey('text-embedding-004', G_KEY)).toMatchObject({ ok: false, code: 'model_not_found' });
  });

  it('listModels keeps text generators, newest version first', async () => {
    const m = (name: string, methods = ['generateContent']) => ({ name: `models/${name}`, supportedGenerationMethods: methods });
    const calls = stubFetch(
      jsonResponse({
        models: [
          m('gemini-2.0-flash'),
          m('gemini-3.1-pro-preview'),
          m('gemini-2.5-flash'),
          m('gemini-embedding-001', ['embedContent']),
          m('gemini-2.5-flash-preview-tts'),
          m('gemini-2.5-flash-image'),
          m('gemini-live-2.5-flash'),
          m('gemini-2.5-flash-native-audio'),
          m('text-bison'),
          m('gemini-2.5-pro'),
        ],
      }),
    );
    expect(await geminiAdapter.listModels(G_KEY)).toEqual(['gemini-3.1-pro-preview', 'gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash']);
    expect(calls[0]?.url).toBe('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000');
  });

  it('accepts audio and transcribes with a verbatim prompt', async () => {
    expect(geminiAdapter.acceptsAudio('anything')).toBe(true);
    const calls = stubFetch(jsonResponse({ candidates: [{ content: { parts: [{ text: ' two coffees \n' }] } }] }));
    expect(await geminiAdapter.transcribe?.(G_KEY, 'UklGRg==')).toBe('two coffees');
    const sent = body(calls[0]);
    expect(sent.contents[0].parts).toEqual([
      { inlineData: { mimeType: 'audio/wav', data: 'UklGRg==' } },
      { text: 'Transcribe this recording verbatim in the language spoken. Output only the words.' },
    ]);
    expect(sent.generationConfig).toMatchObject({ temperature: 0, thinkingConfig: { thinkingBudget: 0 } });
  });
});

describe('openai', () => {
  const URL = 'https://api.openai.com/v1/chat/completions';
  const reply = (message: Record<string, unknown>) => jsonResponse({ choices: [{ message }] });

  it('builds messages for text, image, system and maxTokens with Bearer auth', async () => {
    const calls = stubFetch(reply({ content: 'hello' }));
    const res = await openaiAdapter.generate('gpt-5.4-mini', O_KEY, { ...REQ, temperature: 0.3, maxTokens: 64 });
    expect(res).toEqual({ text: 'hello', toolCalls: [] });
    expect(calls[0]?.url).toBe(URL);
    expect(headers(calls[0]).Authorization).toBe(`Bearer ${O_KEY}`);
    expect(body(calls[0])).toEqual({
      model: 'gpt-5.4-mini',
      messages: [
        { role: 'system', content: 'Be brief.' },
        { role: 'user', content: [{ type: 'text', text: 'hi' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } }] },
      ],
      temperature: 0.3,
      max_completion_tokens: 64,
    });
  });

  it('converts tools (nullable, no propertyOrdering) and replays calls and results', async () => {
    const calls = stubFetch(reply({ content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{"n":4}' } }, { id: 'call_2', type: 'function', function: { name: 'lookup', arguments: '{oops' } }] }));
    const res = await openaiAdapter.generate('gpt-5.4', O_KEY, { ...REQ, tools: [TOOL] });
    expect(res.toolCalls).toEqual([
      { id: 'call_1', name: 'lookup', args: { n: 4 } },
      { id: 'call_2', name: 'lookup', args: {} },
    ]);
    expect(body(calls[0]).tools).toEqual([
      {
        type: 'function',
        function: {
          name: 'lookup',
          description: 'Find things',
          parameters: { type: 'object', properties: { note: { type: ['string', 'null'] }, n: { type: 'number' } }, required: ['n'] },
        },
      },
    ]);

    const messages: ChatMessage[] = [
      { role: 'assistant', text: '', toolCalls: res.toolCalls },
      { role: 'tool', results: [{ id: 'call_1', name: 'lookup', content: 'A' }, { id: 'call_2', name: 'lookup', content: 'B' }] },
    ];
    stubFetch(reply({ content: 'done' }));
    const again = stubFetch(reply({ content: 'done' }));
    await openaiAdapter.generate('gpt-5.4', O_KEY, { system: '', messages, tools: [TOOL] });
    expect(body(again[0]).messages).toEqual([
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          { id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{"n":4}' } },
          { id: 'call_2', type: 'function', function: { name: 'lookup', arguments: '{}' } },
        ],
      },
      { role: 'tool', tool_call_id: 'call_1', content: 'A' },
      { role: 'tool', tool_call_id: 'call_2', content: 'B' },
    ]);
  });

  it('json mode sets response_format and puts the schema in the system message', async () => {
    const calls = stubFetch(reply({ content: '{"n":1}' }));
    await openaiAdapter.generate('gpt-5.4', O_KEY, { ...REQ, json: { schema: SCHEMA } });
    const sent = body(calls[0]);
    expect(sent.response_format).toEqual({ type: 'json_object' });
    expect(sent.messages[0].content).toMatch(/^Be brief\.\n\nReply with only a JSON object matching this JSON Schema: \{"type":"object"/);
    expect(sent.messages[0].content).not.toContain('propertyOrdering');
  });

  it('sends audio only to audio models', async () => {
    const audio: ChatMessage[] = [{ role: 'user', parts: [{ kind: 'audio', mimeType: 'audio/wav', data: 'UklGRg==' }] }];
    const calls = stubFetch(reply({ content: 'ok' }));
    const err = await failure(openaiAdapter.generate('gpt-5.4-mini', O_KEY, { system: '', messages: audio }));
    expect(err.code).toBe('audio_unsupported');
    expect(err.provider).toBe('openai');
    expect(calls).toHaveLength(0);
    expect(openaiAdapter.acceptsAudio('gpt-audio-mini')).toBe(true);
    expect(openaiAdapter.acceptsAudio('gpt-5.4')).toBe(false);
    await openaiAdapter.generate('gpt-audio-mini', O_KEY, { system: '', messages: audio });
    expect(body(calls[0]).messages[0].content).toEqual([{ type: 'input_audio', input_audio: { data: 'UklGRg==', format: 'wav' } }]);
  });

  it('retries once without temperature when it is refused', async () => {
    const calls = stubFetch(
      jsonResponse({ error: { message: "Unsupported value: 'temperature' does not support 0.2 with this model.", code: 'unsupported_value' } }, 400),
      reply({ content: 'ok' }),
    );
    expect((await openaiAdapter.generate('o4-mini', O_KEY, { ...REQ, temperature: 0.2 })).text).toBe('ok');
    expect(body(calls[0]).temperature).toBe(0.2);
    expect(body(calls[1]).temperature).toBeUndefined();
    // Remembered: the next call to that model leaves temperature out from the start.
    const later = stubFetch(reply({ content: 'ok' }));
    await openaiAdapter.generate('o4-mini', O_KEY, { ...REQ, temperature: 0.2 });
    expect(later).toHaveLength(1);
    expect(body(later[0]).temperature).toBeUndefined();
    const again = stubFetch(jsonResponse({ error: { message: 'Unsupported parameter: temperature' } }, 400));
    expect((await failure(openaiAdapter.generate('o3-mini', O_KEY, { ...REQ, temperature: 0.2 }))).code).toBe('unknown');
    expect(again).toHaveLength(2);
  });

  it('asks for one tool call at a time and rejects tool-call syntax leaked into the text', async () => {
    const calls = stubFetch(reply({ content: 'ok' }));
    await openaiAdapter.generate('gpt-5.4', O_KEY, { ...REQ, tools: [{ name: 'list_bills', description: 'd', parameters: { type: 'object', properties: {} } }] });
    expect(body(calls[0]).parallel_tool_calls).toBe(false);
    stubFetch(reply({ content: 'to=multi_tool_use.parallel  json {"tool_uses":[{"recipient_name":"functions.list_entries"}]}' }));
    expect((await failure(openaiAdapter.generate('gpt-5.4', O_KEY, REQ))).code).toBe('bad_response');
  });

  it('maps model_not_found error codes and reports empty answers', async () => {
    stubFetch(jsonResponse({ error: { message: 'The model does not exist', code: 'model_not_found' } }, 400));
    expect((await failure(openaiAdapter.generate('nope', O_KEY, REQ))).code).toBe('model_not_found');
    stubFetch(reply({ content: '' }));
    expect((await failure(openaiAdapter.generate('gpt-5.4', O_KEY, REQ))).code).toBe('bad_response');
    stubFetch(jsonResponse({ error: { message: 'x' } }, 401));
    expect((await failure(openaiAdapter.generate('gpt-5.4', O_KEY, REQ))).message).toBe('OpenAI rejected the API key.');
  });

  it('checkKey and listModels hit the models endpoints', async () => {
    const calls = stubFetch(jsonResponse({ id: 'gpt-5.4' }));
    await openaiAdapter.checkKey('gpt-5.4', O_KEY);
    expect(calls[0]?.url).toBe('https://api.openai.com/v1/models/gpt-5.4');
    const list = stubFetch(
      jsonResponse({
        data: [
          { id: 'gpt-4o', created: 1 },
          { id: 'gpt-5.4', created: 5 },
          { id: 'text-embedding-3-small', created: 9 },
          { id: 'whisper-1', created: 9 },
          { id: 'gpt-4o-mini-tts', created: 9 },
          { id: 'gpt-4o-transcribe', created: 9 },
          { id: 'gpt-realtime', created: 9 },
          { id: 'gpt-image-1', created: 9 },
          { id: 'dall-e-3', created: 9 },
          { id: 'omni-moderation-latest', created: 9 },
          { id: 'gpt-4o-search-preview', created: 9 },
          { id: 'gpt-audio', created: 9 },
          { id: 'o3', created: 3 },
          { id: 'chatgpt-4o-latest', created: 2 },
          { id: 'davinci-002', created: 9 },
        ],
      }),
    );
    expect(await openaiAdapter.listModels(O_KEY)).toEqual(['gpt-5.4', 'o3', 'chatgpt-4o-latest', 'gpt-4o']);
    expect(list[0]?.url).toBe('https://api.openai.com/v1/models');
  });

  it('transcribe posts FormData and falls back to whisper-1', async () => {
    const calls = stubFetch(jsonResponse({ text: ' two coffees ' }));
    expect(await openaiAdapter.transcribe?.(O_KEY, 'UklGRg==', { language: 'fr' })).toBe('two coffees');
    expect(calls[0]?.url).toBe('https://api.openai.com/v1/audio/transcriptions');
    expect(headers(calls[0]).Authorization).toBe(`Bearer ${O_KEY}`);
    expect(headers(calls[0])['Content-Type']).toBeUndefined();
    const form = calls[0]?.init.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect(form.get('model')).toBe('gpt-4o-mini-transcribe');
    expect(form.get('language')).toBe('fr');
    const file = form.get('file') as File;
    expect(file.name).toBe('recording.wav');
    expect(file.size).toBe(4);

    const fallback = stubFetch(jsonResponse({ error: { message: 'The model `gpt-4o-mini-transcribe` does not exist' } }, 404), jsonResponse({ text: 'ok' }));
    expect(await openaiAdapter.transcribe?.(O_KEY, 'UklGRg==')).toBe('ok');
    expect((fallback[1]?.init.body as FormData).get('model')).toBe('whisper-1');
    expect((fallback[1]?.init.body as FormData).get('language')).toBeNull();
  });
});

describe('anthropic', () => {
  const URL = 'https://api.anthropic.com/v1/messages';
  const reply = (content: unknown[]) => jsonResponse({ content, stop_reason: 'end_turn' });

  it('sends the browser-access headers and maps text and image', async () => {
    const calls = stubFetch(reply([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }]));
    const res = await anthropicAdapter.generate('claude-haiku-5-5', A_KEY, { ...REQ, temperature: 0.1 });
    expect(res.text).toBe('ab');
    expect(calls[0]?.url).toBe(URL);
    expect(headers(calls[0])).toEqual({
      'x-api-key': A_KEY,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
      'content-type': 'application/json',
    });
    expect(body(calls[0])).toEqual({
      model: 'claude-haiku-5-5',
      system: 'Be brief.',
      max_tokens: 2048,
      temperature: 0.1,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } }] }],
    });
    await anthropicAdapter.generate('claude-haiku-5-5', A_KEY, { ...REQ, maxTokens: 99 });
    expect(body(calls[1]).max_tokens).toBe(99);
  });

  it('parses tool_use, replays native content, and merges same-role turns', async () => {
    const content = [{ type: 'text', text: 'checking' }, { type: 'tool_use', id: 'tu_1', name: 'lookup', input: { n: 7 } }];
    const calls = stubFetch(reply(content));
    const res = await anthropicAdapter.generate('claude-sonnet-5-5', A_KEY, { ...REQ, tools: [TOOL] });
    expect(res.toolCalls).toEqual([{ id: 'tu_1', name: 'lookup', args: { n: 7 } }]);
    expect(res.native).toEqual({ provider: 'anthropic', content });
    expect(body(calls[0]).tools).toEqual([
      {
        name: 'lookup',
        description: 'Find things',
        input_schema: { type: 'object', properties: { note: { type: ['string', 'null'] }, n: { type: 'number' } }, required: ['n'] },
      },
    ]);

    const messages: ChatMessage[] = [
      ...REQ.messages,
      { role: 'assistant', text: res.text, toolCalls: res.toolCalls, native: res.native },
      { role: 'tool', results: [{ id: 'tu_1', name: 'lookup', content: 'found' }] },
      { role: 'user', parts: [{ kind: 'text', text: 'and then?' }] },
    ];
    await anthropicAdapter.generate('claude-sonnet-5-5', A_KEY, { ...REQ, messages, tools: [TOOL] });
    const sent = body(calls[1]).messages;
    expect(sent).toHaveLength(3);
    expect(sent[1]).toEqual({ role: 'assistant', content });
    expect(sent[2]).toEqual({
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: 'found' }, { type: 'text', text: 'and then?' }],
    });
  });

  it('rebuilds tool_use blocks without native content', async () => {
    const calls = stubFetch(reply([{ type: 'text', text: 'k' }]));
    await anthropicAdapter.generate('claude-haiku-5-5', A_KEY, {
      system: '',
      messages: [
        { role: 'user', parts: [{ kind: 'text', text: 'q' }] },
        { role: 'assistant', text: 'hm', toolCalls: [{ id: 'c1', name: 'lookup', args: { n: 1 } }], native: { provider: 'gemini', content: [] } },
      ],
    });
    expect(body(calls[0]).system).toBeUndefined();
    expect(body(calls[0]).messages[1].content).toEqual([{ type: 'text', text: 'hm' }, { type: 'tool_use', id: 'c1', name: 'lookup', input: { n: 1 } }]);
  });

  it('json mode appends the schema to the system prompt only', async () => {
    const calls = stubFetch(reply([{ type: 'text', text: '{}' }]));
    await anthropicAdapter.generate('claude-haiku-5-5', A_KEY, { ...REQ, json: { schema: SCHEMA } });
    const sent = body(calls[0]);
    expect(sent.system).toMatch(/^Be brief\.\n\nReply with only a JSON object matching this JSON Schema: \{"type":"object"/);
    expect(sent.messages).toHaveLength(1);
    expect(sent.thinking).toBeUndefined();
  });

  it('refuses audio without calling the network', async () => {
    const calls = stubFetch(reply([{ type: 'text', text: 'x' }]));
    const err = await failure(anthropicAdapter.generate('claude-haiku-5-5', A_KEY, { system: '', messages: [{ role: 'user', parts: [{ kind: 'audio', mimeType: 'audio/wav', data: 'AA==' }] }] }));
    expect(err.code).toBe('audio_unsupported');
    expect(err.provider).toBe('anthropic');
    expect(calls).toHaveLength(0);
    expect(anthropicAdapter.acceptsAudio('claude-haiku-5-5')).toBe(false);
    expect(anthropicAdapter.transcribe).toBeUndefined();
  });

  it('retries once without temperature when it is refused', async () => {
    const calls = stubFetch(
      jsonResponse({ type: 'error', error: { type: 'invalid_request_error', message: '`temperature` is deprecated for this model.' } }, 400),
      reply([{ type: 'text', text: 'ok' }]),
    );
    expect((await anthropicAdapter.generate('claude-opus-x', A_KEY, { ...REQ, temperature: 0.5 })).text).toBe('ok');
    expect(body(calls[0]).temperature).toBe(0.5);
    expect(body(calls[1]).temperature).toBeUndefined();
  });

  it('maps Anthropic error types and 529 overload', async () => {
    stubFetch(jsonResponse({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }, 400));
    expect((await failure(anthropicAdapter.generate('m', A_KEY, REQ))).code).toBe('invalid_key');
    stubFetch(jsonResponse({ type: 'error', error: { type: 'not_found_error', message: 'model: m' } }, 400));
    expect((await failure(anthropicAdapter.generate('m', A_KEY, REQ))).code).toBe('model_not_found');
    stubFetch(jsonResponse({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }, 529));
    const err = await failure(anthropicAdapter.generate('m', A_KEY, REQ));
    expect(err.code).toBe('quota');
    expect(err.status).toBe(529);
    stubFetch(reply([]));
    expect((await failure(anthropicAdapter.generate('m', A_KEY, REQ))).code).toBe('bad_response');
  });

  it('checkKey and listModels hit the models endpoints', async () => {
    const calls = stubFetch(jsonResponse({ id: 'claude-haiku-5-5' }));
    expect(await anthropicAdapter.checkKey('claude-haiku-5-5', A_KEY)).toEqual({ ok: true, model: 'claude-haiku-5-5' });
    expect(calls[0]?.url).toBe('https://api.anthropic.com/v1/models/claude-haiku-5-5');
    expect(headers(calls[0])['anthropic-dangerous-direct-browser-access']).toBe('true');
    const list = stubFetch(jsonResponse({ data: [{ id: 'claude-b' }, { id: 'claude-a' }] }));
    expect(await anthropicAdapter.listModels(A_KEY)).toEqual(['claude-b', 'claude-a']);
    expect(list[0]?.url).toBe('https://api.anthropic.com/v1/models?limit=100');
  });
});

describe('client registration', () => {
  it('routes generate, listModels and capability checks to the adapters', async () => {
    const calls = stubFetch(jsonResponse({ content: [{ type: 'text', text: 'via client' }] }));
    const res = await generate({ provider: 'anthropic', model: 'claude-haiku-5-5', key: A_KEY }, REQ);
    expect(res.text).toBe('via client');
    expect(calls[0]?.url).toBe('https://api.anthropic.com/v1/messages');

    stubFetch(jsonResponse({ data: [{ id: 'gpt-5.4', created: 1 }] }));
    expect(await listModels('openai', O_KEY)).toEqual(['gpt-5.4']);
    expect(acceptsAudio({ provider: 'gemini', model: 'gemini-2.5-flash' })).toBe(true);
    expect(canTranscribe('openai')).toBe(true);
    expect(canTranscribe('anthropic')).toBe(false);
  });
});
