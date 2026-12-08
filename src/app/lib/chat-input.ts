/**
 * The chat composer's photo and voice: a photo goes to the model with the message (a small copy
 * is kept for the bubble); a voice note is written down first, by whichever key can transcribe,
 * and sent as text.
 */
import { signal } from '@preact/signals';
import { lang, type TKey } from '../i18n';
import { transcribe } from './ai/client';
import { Recorder } from './audio';
import { pickTranscriber } from './capture';
import { sendChat, type Depth } from './chat';
import { audioPart, blobToBase64, imagePart } from './gemini';
import { downscaleToJpeg } from './image';
import { resolveModel } from './store';

export const MAX_VOICE_MS = 60_000;

export type VoiceState = { kind: 'idle' } | { kind: 'recording'; since: number } | { kind: 'working' } | { kind: 'error'; key: TKey };
export const voice = signal<VoiceState>({ kind: 'idle' });

let recorder: Recorder | null = null;
let limit: ReturnType<typeof setTimeout> | undefined;

/** Call from the tap itself: the recorder asks for the microphone inside that gesture. */
export async function startVoice(): Promise<void> {
  if (voice.value.kind === 'recording' || voice.value.kind === 'working') return;
  const rec = new Recorder();
  recorder = rec;
  voice.value = { kind: 'recording', since: performance.now() };
  try {
    await rec.start(() => {});
  } catch (err) {
    if (recorder !== rec) return;
    recorder = null;
    const name = err instanceof Error || err instanceof DOMException ? err.name : '';
    voice.value = { kind: 'error', key: name === 'NotAllowedError' || name === 'SecurityError' ? 'chat.voice.denied' : 'chat.voice.failed' };
    return;
  }
  limit = setTimeout(() => void stopVoice(true, 'auto'), MAX_VOICE_MS);
}

/** Stops listening; with `send`, writes it down and sends it. */
export async function stopVoice(send: boolean, depth: Depth | 'auto'): Promise<void> {
  clearTimeout(limit);
  const rec = recorder;
  recorder = null;
  if (!rec || voice.value.kind !== 'recording') return;
  if (!send) {
    rec.cancel();
    voice.value = { kind: 'idle' };
    return;
  }
  voice.value = { kind: 'working' };
  try {
    const blob = await rec.stop();
    const fast = resolveModel('fast');
    const who = fast ? pickTranscriber(fast.provider) : null;
    if (!who || blob.size === 0) throw new Error('no transcriber');
    const wav = await audioPart(blob);
    if (wav.kind !== 'audio') throw new Error('no audio');
    const text = (await transcribe(who.provider, who.key, wav.data, { language: lang.value })).trim();
    if (!text) throw new Error('empty');
    voice.value = { kind: 'idle' };
    void sendChat(text, depth, { voice: true });
  } catch {
    voice.value = { kind: 'error', key: 'chat.voice.failed' };
  }
}

export function clearVoiceError(): void {
  if (voice.value.kind === 'error') voice.value = { kind: 'idle' };
}

async function thumbnail(file: Blob): Promise<string> {
  try {
    const small = await downscaleToJpeg(file, 360, 0.7);
    return `data:image/jpeg;base64,${await blobToBase64(small)}`;
  } catch {
    return '';
  }
}

/** Sends a photo, with whatever is typed, as one message. */
export async function sendPhoto(file: Blob, text: string, depth: Depth | 'auto'): Promise<void> {
  const [part, thumb] = await Promise.all([imagePart(file), thumbnail(file)]);
  await sendChat(text, depth, { image: { part, thumb } });
}
