import { afterEach, describe, expect, it, vi } from 'vitest';
import { anthropicAdapter } from '@app/lib/ai/providers/anthropic';
import { geminiAdapter } from '@app/lib/ai/providers/gemini';
import { splitSse } from '@app/lib/ai/providers/http';
import { openaiAdapter } from '@app/lib/ai/providers/openai';
import { AiError, type GenerateRequest } from '@app/lib/ai/types';

const REQ: GenerateRequest = {
  system: 'Be brief.',
  messages: [{ role: 'user', parts: [{ kind: 'text', text: 'hi' }] }],
  tools: [{ name: 'lookup', description: 'Find', parameters: { type: 'object', properties: { q: { type: 'string' } } } }],
};

/** A streamed body, delivered in small, uneven pieces so events split across reads. */
function sse(events: Array<{ event?: string; data: unknown }>, status = 200): Response {
  const text = events.map((e) => `${e.event ? `event: ${e.event}\n` : ''}data: ${typeof e.data === 'string' ? e.data : JSON.stringify(e.data)}\n\n`).join('');
  const bytes = new TextEncoder().encode(text);
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < bytes.length; i += 7) c.enqueue(bytes.subarray(i, i + 7));
      c.close();
    },
  });
  return new Response(stream, { status, headers: { 'content-type': 'text/event-stream' } });
}

function stub(res: Response): Array<{ url: string; init: RequestInit }> {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return res;
    }),
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe('splitSse', () => {
  it('splits events, joins data lines, keeps the unfinished rest', () => {
    const { events, rest } = splitSse('event: a\ndata: 1\ndata: 2\n\ndata: x\r\n\r\ndata: par');
    expect(events).toEqual([
      { event: 'a', data: '1\n2' },
      { event: '', data: 'x' },
    ]);
    expect(rest).toBe('data: par');
  });
});

describe('streaming', () => {
  it('gemini: asks for SSE, passes text on as it comes, and assembles function calls and the native parts', async () => {
    const calls = stub(
      sse([
        { data: { candidates: [{ content: { role: 'model', parts: [{ text: 'You spent ' }] } }] } },
        { data: { candidates: [{ content: { role: 'model', parts: [{ text: 'thinking…', thought: true }, { text: '12.00 CHF.' }] } }] } },
        { data: { candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'lookup', args: { q: 'x' } }, thoughtSignature: 'sig' }] }, finishReason: 'STOP' }] } },
      ]),
    );
    const deltas: string[] = [];
    const res = await geminiAdapter.generate('gemini-x', 'AIzaSyTEST_key-0123456789abcdefghijklm', REQ, { onText: (d) => deltas.push(d) });
    expect(calls[0]?.url).toContain(':streamGenerateContent?alt=sse');
    expect(deltas).toEqual(['You spent ', '12.00 CHF.']);
    expect(res.text).toBe('You spent 12.00 CHF.');
    expect(res.toolCalls).toEqual([{ id: 'lookup-0', name: 'lookup', args: { q: 'x' } }]);
    expect((res.native?.content as unknown[]).length).toBe(4);
  });

  it('gemini: never streams a json request', async () => {
    const calls = stub(new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"a":1}' }] } }] }), { status: 200 }));
    await geminiAdapter.generate('gemini-x', 'AIzaSyTEST_key-0123456789abcdefghijklm', { ...REQ, json: { schema: { type: 'object' } } }, { onText: () => {} });
    expect(calls[0]?.url).toContain(':generateContent');
  });

  it('openai: stream: true, content deltas, and tool calls put together from pieces', async () => {
    const calls = stub(
      sse([
        { data: { choices: [{ delta: { role: 'assistant', content: 'Hel' } }] } },
        { data: { choices: [{ delta: { content: 'lo' } }] } },
        { data: { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'look', arguments: '{"q":' } }] } }] } },
        { data: { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'up', arguments: '"x"}' } }] }, finish_reason: 'tool_calls' }] } },
        { data: '[DONE]' },
      ]),
    );
    const deltas: string[] = [];
    const res = await openaiAdapter.generate('gpt-x', 'sk-proj-TESTKEY0123456789abcdefghij', REQ, { onText: (d) => deltas.push(d) });
    expect(JSON.parse(String(calls[0]?.init.body)).stream).toBe(true);
    expect(deltas.join('')).toBe('Hello');
    expect(res).toMatchObject({ text: 'Hello', toolCalls: [{ id: 'call_1', name: 'lookup', args: { q: 'x' } }] });
  });

  it('anthropic: blocks open, grow and close; text deltas are passed on; native blocks keep thinking signatures', async () => {
    stub(
      sse([
        { event: 'message_start', data: { type: 'message_start', message: { content: [] } } },
        { event: 'content_block_start', data: { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } } },
        { event: 'content_block_delta', data: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'hmm' } } },
        { event: 'content_block_delta', data: { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'SIG' } } },
        { event: 'content_block_stop', data: { type: 'content_block_stop', index: 0 } },
        { event: 'content_block_start', data: { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } } },
        { event: 'content_block_delta', data: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Let me check.' } } },
        { event: 'content_block_stop', data: { type: 'content_block_stop', index: 1 } },
        { event: 'content_block_start', data: { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'tu_1', name: 'lookup', input: {} } } },
        { event: 'content_block_delta', data: { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"q": "' } } },
        { event: 'content_block_delta', data: { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: 'x"}' } } },
        { event: 'content_block_stop', data: { type: 'content_block_stop', index: 2 } },
        { event: 'message_delta', data: { type: 'message_delta', delta: { stop_reason: 'tool_use' } } },
        { event: 'message_stop', data: { type: 'message_stop' } },
      ]),
    );
    const deltas: string[] = [];
    const res = await anthropicAdapter.generate('claude-x', 'sk-ant-api03-TESTKEY0123456789abcdef', REQ, { onText: (d) => deltas.push(d) });
    expect(deltas).toEqual(['Let me check.']);
    expect(res.toolCalls).toEqual([{ id: 'tu_1', name: 'lookup', args: { q: 'x' } }]);
    expect(res.native?.content).toEqual([
      { type: 'thinking', thinking: 'hmm', signature: 'SIG' },
      { type: 'text', text: 'Let me check.' },
      { type: 'tool_use', id: 'tu_1', name: 'lookup', input: { q: 'x' } },
    ]);
  });

  it('anthropic: an error event mid-stream becomes an AiError (overloaded reads as quota)', async () => {
    stub(sse([{ event: 'error', data: { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } } }]));
    const err = await anthropicAdapter.generate('claude-x', 'sk-ant-api03-TESTKEY0123456789abcdef', REQ, { onText: () => {} }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AiError);
    expect((err as AiError).code).toBe('quota');
  });

  it('a failed status is read as an error body, as without streaming', async () => {
    stub(new Response(JSON.stringify({ error: { code: 429, message: 'slow down' } }), { status: 429 }));
    const err = await geminiAdapter.generate('gemini-x', 'AIzaSyTEST_key-0123456789abcdefghijklm', REQ, { onText: () => {} }).catch((e: unknown) => e);
    expect((err as AiError).code).toBe('quota');
  });
});
