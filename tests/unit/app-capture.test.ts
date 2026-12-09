/**
 * Recording a voice note (src/app/lib/capture.ts, spec §3.4 and §13): it listens until "Stop & send"
 * or Cancel, through the permission prompt too. The browser's microphone and recorder are small
 * fakes, and the clock is a stub.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ai = vi.hoisted(() => ({
  openChat: vi.fn(),
  parseExpenses: vi.fn(),
  acceptsAudio: vi.fn(),
  canTranscribe: vi.fn(),
  transcribe: vi.fn(),
}));
vi.mock('@app/lib/chat', () => ({ openChat: ai.openChat }));
vi.mock('@app/lib/ai/client', () => ({ acceptsAudio: ai.acceptsAudio, canTranscribe: ai.canTranscribe, transcribe: ai.transcribe }));
vi.mock('@app/lib/gemini', async (original) => ({
  ...(await original<typeof import('@app/lib/gemini')>()),
  parseExpenses: ai.parseExpenses,
  audioPart: async () => ({ kind: 'audio', mimeType: 'audio/wav', data: 'V0FW' }),
}));

class FakeTrack {
  stopped = false;
  stop(): void {
    this.stopped = true;
  }
}

class FakeStream {
  readonly track = new FakeTrack();
  getTracks(): FakeTrack[] {
    return [this.track];
  }
}

class FakeMediaRecorder extends EventTarget {
  static instances: FakeMediaRecorder[] = [];
  static isTypeSupported(): boolean {
    return true;
  }
  state: 'inactive' | 'recording' = 'inactive';
  mimeType = 'audio/webm;codecs=opus';
  constructor(readonly stream: FakeStream) {
    super();
    FakeMediaRecorder.instances.push(this);
  }
  start(): void {
    this.state = 'recording';
  }
  stop(): void {
    if (this.state === 'inactive') return;
    this.state = 'inactive';
    // Like browsers: a last dataavailable, then stop, asynchronously.
    setTimeout(() => {
      this.dispatchEvent(Object.assign(new Event('dataavailable'), { data: new Blob([new Uint8Array([1, 2, 3])], { type: this.mimeType }) }));
      this.dispatchEvent(new Event('stop'));
    }, 0);
  }
}

class FakeAudioContext {
  state = 'running';
  readonly sampleRate = 48_000;
  createMediaStreamSource(): { connect(): void; disconnect(): void } {
    return { connect: () => undefined, disconnect: () => undefined };
  }
  createAnalyser(): { fftSize: number; frequencyBinCount: number; getByteFrequencyData(): void } {
    return { fftSize: 2048, frequencyBinCount: 128, getByteFrequencyData: () => undefined };
  }
  async resume(): Promise<void> {
    this.state = 'running';
  }
  async close(): Promise<void> {
    this.state = 'closed';
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let now: number;
let stream: FakeStream;
let mic: ReturnType<typeof deferred<FakeStream>>;
type Capture = typeof import('@app/lib/capture');
let recording: Capture | undefined;

async function load(): Promise<Capture> {
  vi.resetModules();
  recording = await import('@app/lib/capture');
  return recording;
}

/** Lets promises and the fake recorder's stop settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const micDevice = () => FakeMediaRecorder.instances[0];

beforeEach(() => {
  for (const fn of Object.values(ai)) fn.mockReset();
  now = 0;
  stream = new FakeStream();
  mic = deferred<FakeStream>();
  FakeMediaRecorder.instances = [];
  vi.stubGlobal('performance', { now: () => now });
  vi.stubGlobal('document', { documentElement: {} });
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn(() => mic.promise) } });
  vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
  vi.stubGlobal('AudioContext', FakeAudioContext);
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
});

afterEach(() => {
  recording?.closeCapture(); // stops the timers of a note still listening
  vi.unstubAllGlobals();
});

describe('a voice note', () => {
  it('listens until Stop & send, then sends', async () => {
    const { capture, finishRecording, startRecording } = await load();
    void startRecording();
    expect(capture.value).toEqual({ kind: 'recording', starting: true });
    mic.resolve(stream);
    await settle();
    expect(capture.value).toEqual({ kind: 'recording', starting: false });
    expect(micDevice()?.state).toBe('recording');

    now = 5000; // nothing ends it by itself before the 60 s cap
    await settle();
    expect(micDevice()?.state).toBe('recording');

    void finishRecording(true);
    await settle();
    // Sent: the recorder stopped, the microphone was released, and the note went to Gemini (no key here).
    expect(micDevice()?.state).toBe('inactive');
    expect(stream.track.stopped).toBe(true);
    expect(capture.value).toMatchObject({ kind: 'error', code: 'invalid_key', input: { mode: 'voice', durationMs: 5000 } });
  });

  it('Cancel drops it and lets go of the microphone', async () => {
    const { capture, finishRecording, startRecording } = await load();
    void startRecording();
    mic.resolve(stream);
    await settle();
    now = 2000;
    void finishRecording(false);
    await settle();
    expect(micDevice()?.state).toBe('inactive');
    expect(stream.track.stopped).toBe(true);
    expect(capture.value).toEqual({ kind: 'idle' });
  });

  it('keeps listening once the permission prompt is allowed', async () => {
    const { capture, startRecording } = await load();
    void startRecording();
    await settle();
    now = 3000; // "Allow" took a while
    mic.resolve(stream);
    await settle();
    expect(capture.value).toEqual({ kind: 'recording', starting: false });
    expect(micDevice()?.state).toBe('recording');
  });

  it('shows the microphone error after "Don\'t allow"', async () => {
    const { capture, startRecording } = await load();
    void startRecording();
    await settle();
    mic.reject(new DOMException('Permission denied', 'NotAllowedError'));
    await settle();
    expect(capture.value).toEqual({ kind: 'error', input: null, code: 'micDenied' });
  });

  it('cancelled while the prompt is up: nothing records once allowed', async () => {
    const { capture, finishRecording, startRecording } = await load();
    void startRecording();
    void finishRecording(false);
    mic.resolve(stream);
    await settle();
    expect(capture.value).toEqual({ kind: 'idle' });
    expect(stream.track.stopped).toBe(true);
  });
});

describe('routing what is typed or said', () => {
  const logged = { transcript: 'Coffee 4', entries: [], reply: null, intent: 'log' as const, depth: 'quick' as const };
  const oneEntry = {
    amount_cents: 400,
    currency: 'CHF',
    description: 'Coffee',
    category: null,
    occurred_at: '2026-10-05T14:30',
    note: null,
    confidence: 0.9,
    repeat: null,
  };

  async function withKeys(keys: Record<string, string>, fast?: { provider: 'gemini' | 'openai' | 'anthropic'; model: string }) {
    const cap = await load();
    const store = await import('@app/lib/store');
    store.aiKeys.value = keys;
    if (fast) store.modelPrefs.value = { fast };
    return cap;
  }

  it('a /deep prefix goes to the chat without calling the model', async () => {
    const { capture, composerText, submitText } = await withKeys({ gemini: 'g' });
    composerText.value = '/deep why is food up?';
    submitText('/deep why is food up?');
    await settle();
    expect(ai.parseExpenses).not.toHaveBeenCalled();
    expect(ai.openChat).toHaveBeenCalledWith('why is food up?', 'deep');
    expect(capture.value).toEqual({ kind: 'idle' });
    expect(composerText.value).toBe('');
  });

  it('an ask: prefix is a quick chat question, even without any key', async () => {
    const { capture, submitText } = await withKeys({});
    submitText('ask: coffee total?');
    await settle();
    expect(ai.openChat).toHaveBeenCalledWith('coffee total?', 'quick');
    expect(capture.value).toEqual({ kind: 'idle' });
  });

  it('a model-detected question goes to the chat with the depth it picked', async () => {
    const { capture, composerText, submitText } = await withKeys({ gemini: 'g' });
    ai.parseExpenses.mockResolvedValueOnce({ ...logged, transcript: 'where can I save?', intent: 'ask', depth: 'deep' });
    composerText.value = 'where can I save?';
    submitText('where can I save?');
    await settle();
    expect(ai.parseExpenses.mock.calls[0]?.[0]).toMatchObject({ provider: 'gemini', key: 'g' });
    expect(ai.openChat).toHaveBeenCalledWith('where can I save?', 'deep');
    expect(capture.value).toEqual({ kind: 'idle' });
    expect(composerText.value).toBe('');
  });

  it('an expense shows the result as before and does not open the chat', async () => {
    const { capture, submitText } = await withKeys({ gemini: 'g' });
    ai.parseExpenses.mockResolvedValueOnce({ ...logged, entries: [oneEntry] });
    submitText('Coffee 4');
    await settle();
    expect(capture.value).toMatchObject({ kind: 'result' });
    expect(ai.openChat).not.toHaveBeenCalled();
  });

  it('an Apple Pay payment is logged at the moment it was paid, never sent to the chat', async () => {
    const { capture, composerText, submitPayment } = await withKeys({ gemini: 'g' });
    ai.parseExpenses.mockResolvedValueOnce({ ...logged, intent: 'ask', entries: [{ ...oneEntry, description: 'Coop', repeat: 'monthly' }, oneEntry] });
    composerText.value = 'half-typed';
    submitPayment({ id: 'p1', merchant: 'Coop', amount: 'CHF 23.40', card: null, at: '2026-12-08T09:15' });
    await settle();
    expect(ai.parseExpenses.mock.calls[0]?.[1]).toEqual({ kind: 'text', text: 'Coop CHF 23.40' });
    expect(ai.openChat).not.toHaveBeenCalled();
    expect(capture.value).toMatchObject({ kind: 'result', drafts: [{ description: 'Coop', occurredAt: '2026-12-08T09:15', repeat: null }] });
    expect((capture.value as { drafts: unknown[] }).drafts).toHaveLength(1);
    // What was being typed stays where it was.
    expect(composerText.value).toBe('half-typed');
  });

  it('voice with only an Anthropic key cannot be heard', async () => {
    const { capture, finishRecording, startRecording } = await withKeys({ anthropic: 'a' });
    ai.acceptsAudio.mockReturnValue(false);
    ai.canTranscribe.mockImplementation((p: string) => p !== 'anthropic');
    void startRecording();
    mic.resolve(stream);
    await settle();
    now = 5000;
    void finishRecording(true);
    await settle();
    expect(capture.value).toMatchObject({ kind: 'error', code: 'audio_unsupported' });
    expect(ai.parseExpenses).not.toHaveBeenCalled();
  });

  it('voice with an Anthropic fast model and an OpenAI key transcribes first, then parses the text', async () => {
    const { capture, finishRecording, startRecording } = await withKeys({ anthropic: 'a', openai: 'o' }, { provider: 'anthropic', model: 'claude-haiku-4-5' });
    ai.acceptsAudio.mockReturnValue(false);
    ai.canTranscribe.mockImplementation((p: string) => p !== 'anthropic');
    ai.transcribe.mockResolvedValueOnce(' coffee four francs ');
    ai.parseExpenses.mockResolvedValueOnce({ ...logged, transcript: 'coffee four francs', entries: [oneEntry] });
    void startRecording();
    mic.resolve(stream);
    await settle();
    now = 5000;
    void finishRecording(true);
    await settle();
    expect(ai.transcribe).toHaveBeenCalledWith('openai', 'o', 'V0FW', expect.objectContaining({ language: expect.any(String) }));
    expect(ai.parseExpenses.mock.calls[0]?.[0]).toMatchObject({ provider: 'anthropic', key: 'a' });
    expect(ai.parseExpenses.mock.calls[0]?.[1]).toEqual({ kind: 'text', text: 'coffee four francs' });
    expect(capture.value).toMatchObject({ kind: 'result', transcript: 'coffee four francs', input: { mode: 'voice' } });
  });

  it('a spoken question goes to the chat using the transcript', async () => {
    const { capture, finishRecording, startRecording } = await withKeys({ gemini: 'g' });
    ai.acceptsAudio.mockReturnValue(true);
    ai.parseExpenses.mockResolvedValueOnce({ ...logged, transcript: 'how much on coffee?', intent: 'ask', depth: 'quick' });
    void startRecording();
    mic.resolve(stream);
    await settle();
    now = 5000;
    void finishRecording(true);
    await settle();
    expect(ai.transcribe).not.toHaveBeenCalled();
    expect(ai.openChat).toHaveBeenCalledWith('how much on coffee?', 'quick');
    expect(capture.value).toEqual({ kind: 'idle' });
  });
});

describe('offline', () => {
  const oneEntry = {
    amount_cents: 360,
    currency: 'CHF',
    description: 'Tram',
    category: null,
    occurred_at: '2026-10-05T08:10',
    note: null,
    confidence: 0.9,
    repeat: null,
  };
  const parsed = { transcript: 'tram 3.60', entries: [oneEntry], reply: null, intent: 'log' as const, depth: 'quick' as const };

  async function signedIn() {
    const cap = await load();
    const store = await import('@app/lib/store');
    const outbox = await import('@app/lib/outbox');
    outbox.setOutboxStore(outbox.memoryStore());
    store.aiKeys.value = { gemini: 'g' };
    store.user.value = { id: 'u1', email: 'lea@example.com', created_at: 0 };
    await vi.waitFor(() => expect(outbox.outboxReady.value).toBe(true));
    return { ...cap, outbox };
  }

  async function networkError() {
    const { AiError } = await import('@app/lib/ai/types');
    return new AiError('network', 'Failed to fetch');
  }

  it('"Keep for later" keeps what was typed, with when, and takes it out of the composer', async () => {
    const { capture, composerText, keepForLater, submitText, outbox } = await signedIn();
    ai.parseExpenses.mockRejectedValueOnce(await networkError());
    composerText.value = 'tram 3.60';
    submitText('tram 3.60');
    await settle();
    expect(capture.value).toMatchObject({ kind: 'error', code: 'network' });
    await keepForLater();
    expect(capture.value).toEqual({ kind: 'idle' });
    expect(composerText.value).toBe('');
    expect(outbox.keptCaptures.value).toHaveLength(1);
    expect(outbox.keptCaptures.value[0]).toMatchObject({ input: { mode: 'text', text: 'tram 3.60' }, at: expect.any(Number) });
  });

  it('a kept capture is read as of when it was captured and opens the confirm sheet; closing it is done with it', async () => {
    const { capture, closeCapture, resumeKept, outbox } = await signedIn();
    const at = new Date(2026, 9, 5, 8, 10).getTime();
    await outbox.keepCapture({ mode: 'text', text: 'tram 3.60' }, at);
    const keptId = outbox.keptCaptures.value[0]?.id;
    ai.parseExpenses.mockResolvedValueOnce(parsed);
    expect(resumeKept()).toBe(true);
    await settle();
    expect((ai.parseExpenses.mock.calls[0]?.[2] as { now: Date }).now.getTime()).toBe(at);
    expect(capture.value).toMatchObject({ kind: 'result', input: { mode: 'text', text: 'tram 3.60', keptId, at } });
    closeCapture();
    await settle();
    expect(outbox.waitingCount.value).toBe(0);
  });

  it('read again by itself with still no connection: it stays kept, with no sheet', async () => {
    const { capture, discardCapture, resumeKept, outbox } = await signedIn();
    await outbox.keepCapture({ mode: 'text', text: 'tram 3.60' }, Date.now());
    ai.parseExpenses.mockRejectedValueOnce(await networkError());
    resumeKept();
    await settle();
    expect(capture.value).toEqual({ kind: 'idle' });
    expect(outbox.waitingCount.value).toBe(1);

    // Tapped by hand, the error shows; Discard lets it go for good.
    ai.parseExpenses.mockRejectedValueOnce(await networkError());
    resumeKept({ manual: true });
    await settle();
    expect(capture.value).toMatchObject({ kind: 'error', code: 'network' });
    discardCapture();
    await settle();
    expect(outbox.waitingCount.value).toBe(0);
  });

  it('a kept text read again leaves what is being typed in the composer alone', async () => {
    const { capture, closeCapture, composerText, resumeKept, outbox } = await signedIn();
    await outbox.keepCapture({ mode: 'text', text: 'tram 3.60' }, Date.now());
    composerText.value = 'lunch 14';
    ai.parseExpenses.mockResolvedValueOnce(parsed);
    resumeKept();
    await settle();
    expect(capture.value).toMatchObject({ kind: 'result' });
    expect(composerText.value).toBe('lunch 14');
    closeCapture();
    expect(composerText.value).toBe('lunch 14');
  });

  it('after a quiet failure it waits before trying by itself again, unless the connection comes back', async () => {
    const { capture, resumeKept, outbox } = await signedIn();
    await outbox.keepCapture({ mode: 'text', text: 'tram 3.60' }, Date.now());
    ai.parseExpenses.mockRejectedValueOnce(await networkError());
    expect(resumeKept()).toBe(true);
    await settle();
    expect(capture.value).toEqual({ kind: 'idle' });
    // Back to Home a moment later: no sheet flashing again.
    expect(resumeKept()).toBe(false);
    // The 'online' event tries at once.
    ai.parseExpenses.mockResolvedValueOnce(parsed);
    expect(resumeKept({ online: true })).toBe(true);
    await settle();
    expect(capture.value).toMatchObject({ kind: 'result' });
  });

  it('a save that fails offline waits in the outbox with a client id, and the sheet closes', async () => {
    const { capture, saveCapture, submitText, outbox } = await signedIn();
    ai.parseExpenses.mockResolvedValueOnce(parsed);
    submitText('tram 3.60');
    await settle();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))),
    );
    vi.stubGlobal('window', { matchMedia: () => ({ matches: true }), scrollTo: () => undefined });
    expect(await saveCapture()).toBe(true);
    expect(capture.value).toEqual({ kind: 'idle' });
    const [waiting] = outbox.waitingEntries.value;
    expect(waiting?.entry).toMatchObject({ amount_cents: 360, description: 'Tram', occurred_at: '2026-10-05T08:10', source: 'text', client_id: waiting?.id });
    expect(waiting?.id).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
  });
});
