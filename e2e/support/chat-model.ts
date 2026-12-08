/**
 * A scripted stand-in for the chat's model, on top of MockGemini (it is routed after it, so it
 * sees Gemini requests first). It answers like a model would: for each person's message it plays
 * a script of turns, each turn either tool calls or the final text, and every turn may read what
 * the tools returned (the real app's tools, against the real Worker API). Anything that is not a
 * chat request (logging, ask-your-data) falls through to MockGemini. Streamed requests get
 * server-sent events, the text cut into a few pieces.
 */
import type { Page, Route } from '@playwright/test';

type Part = { text?: string; inlineData?: { mimeType: string }; functionCall?: unknown; functionResponse?: { name: string; response: { content: string } } };
type Content = { role?: string; parts?: Part[] };
type Body = { contents?: Content[]; tools?: unknown[]; generationConfig?: { responseSchema?: { properties?: Record<string, unknown> } }; systemInstruction?: { parts?: Part[] } };

/** What the tools have returned since the person's message, by tool name (latest last). */
export type Seen = { results: Array<{ name: string; content: string }>; question: string; system: string; hasImage: boolean };
export type Turn = { calls: Array<{ name: string; args: Record<string, unknown> }> } | { text: string };
export type Script = { match: RegExp; turns: Array<(seen: Seen) => Turn> };

export class ChatModel {
  readonly scripts: Script[] = [];
  /** What a voice note says (the transcription request). */
  transcript = 'How much did I spend on transport this month?';
  /** Hold the final text of the next answer until release() (to look at the live steps). */
  private holding: Array<() => void> | null = null;
  readonly chatRequests: Body[] = [];

  holdFinal(): void {
    this.holding = [];
  }

  release(): void {
    const waiting = this.holding ?? [];
    this.holding = null;
    for (const go of waiting) go();
  }

  async install(page: Page): Promise<void> {
    await page.route('https://generativelanguage.googleapis.com/**', (route) => this.handle(route));
  }

  private async handle(route: Route): Promise<void> {
    const req = route.request();
    if (req.method() !== 'POST') return route.fallback();
    const body = (req.postDataJSON() ?? {}) as Body;
    const parts = (body.contents ?? []).flatMap((c) => c.parts ?? []);
    // Transcription: the audio and the "Transcribe" prompt.
    if (parts.some((p) => p.inlineData?.mimeType.startsWith('audio/')) && parts.some((p) => /Transcribe/.test(p.text ?? ''))) {
      return this.reply(route, req.url(), { text: this.transcript });
    }
    // The chat's quick/deep classifier.
    if (body.generationConfig?.responseSchema?.properties?.depth) {
      const q = parts.map((p) => p.text ?? '').join(' ');
      return this.reply(route, req.url(), { text: JSON.stringify({ depth: /save|why|advice|cut/i.test(q) ? 'deep' : 'quick' }) });
    }
    if (!body.tools?.length) return route.fallback();
    this.chatRequests.push(body);
    const seen = readSeen(body);
    const script = this.scripts.find((s) => s.match.test(seen.question));
    const step = countToolTurns(body);
    const turn = script?.turns[step]?.(seen) ?? { text: `(no script for “${seen.question}”)` };
    if ('text' in turn && this.holding) await new Promise<void>((go) => this.holding?.push(go) ?? go());
    return this.reply(route, req.url(), turn);
  }

  private async reply(route: Route, url: string, turn: Turn): Promise<void> {
    const parts: Array<Record<string, unknown>> = 'text' in turn ? [{ text: turn.text }] : turn.calls.map((c) => ({ functionCall: { name: c.name, args: c.args } }));
    const candidate = (p: unknown[]) => ({ candidates: [{ content: { role: 'model', parts: p }, finishReason: 'STOP', index: 0 }] });
    if (!url.includes('streamGenerateContent')) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(candidate(parts)) });
    // Streamed: text in three pieces, calls in one event.
    const chunks: unknown[][] = 'text' in turn ? pieces(turn.text).map((t) => [{ text: t }]) : [parts];
    const sse = chunks.map((c) => `data: ${JSON.stringify(candidate(c))}\n\n`).join('');
    return route.fulfill({ status: 200, contentType: 'text/event-stream', body: sse });
  }
}

function pieces(text: string): string[] {
  const a = Math.floor(text.length / 3);
  return [text.slice(0, a), text.slice(a, 2 * a), text.slice(2 * a)].filter(Boolean);
}

/** The person's latest message: the last user content that is not tool results. */
function lastQuestionIndex(contents: Content[]): number {
  for (let i = contents.length - 1; i >= 0; i--) {
    const c = contents[i];
    if (c?.role === 'user' && !(c.parts ?? []).some((p) => p.functionResponse)) return i;
  }
  return 0;
}

function countToolTurns(body: Body): number {
  const contents = body.contents ?? [];
  return contents.slice(lastQuestionIndex(contents) + 1).filter((c) => (c.parts ?? []).some((p) => p.functionResponse)).length;
}

function readSeen(body: Body): Seen {
  const contents = body.contents ?? [];
  const at = lastQuestionIndex(contents);
  const own = contents[at]?.parts ?? [];
  const texts = own.map((p) => p.text ?? '').filter((t) => t && !t.startsWith('(Note from the app'));
  const results = contents
    .slice(at + 1)
    .flatMap((c) => c.parts ?? [])
    .flatMap((p) => (p.functionResponse ? [{ name: p.functionResponse.name, content: p.functionResponse.response.content }] : []));
  return {
    question: texts.at(-1) ?? '',
    results,
    system: (body.systemInstruction?.parts ?? []).map((p) => p.text ?? '').join('\n'),
    hasImage: own.some((p) => p.inlineData?.mimeType.startsWith('image/')),
  };
}

/** "[ab12cd34] 2026-10-02 19:00 · 61.50 CHF · Groceries · Manor food hall" → the ids of lines matching `text`. */
export function idsIn(content: string, text: RegExp): string[] {
  return content
    .split('\n')
    .filter((l) => text.test(l))
    .flatMap((l) => (/^\[([0-9a-f]{8})\]/.exec(l)?.[1] ? [/^\[([0-9a-f]{8})\]/.exec(l)![1]!] : []));
}

/** "- Groceries: 412.30 CHF · 9 · 45.81 · 32.1%" lines of aggregate_entries → [label, amount]. */
export function groupsIn(content: string): Array<[string, string]> {
  return content.split('\n').flatMap((l) => {
    const m = /^- (.+?): ([\d  ]+\.\d{2}) CHF/.exec(l);
    return m ? [[m[1]!, m[2]!] as [string, string]] : [];
  });
}
