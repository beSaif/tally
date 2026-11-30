/**
 * The one entry point for model calls (CONTRACT — owned by the providers worker; signatures frozen).
 * Callers pick a ResolvedModel with `resolveModel(tier)` from the store and pass it here.
 */
import type { CallOptions, GenerateRequest, GenerateResult, KeyCheck, ModelRef, ProviderAdapter, ProviderId, ResolvedModel } from './types';
import { AiError } from './types';
import { anthropicAdapter } from './providers/anthropic';
import { geminiAdapter } from './providers/gemini';
import { openaiAdapter } from './providers/openai';

const ADAPTERS: Partial<Record<ProviderId, ProviderAdapter>> = {
  gemini: geminiAdapter,
  openai: openaiAdapter,
  anthropic: anthropicAdapter,
};

export function adapterFor(provider: ProviderId): ProviderAdapter {
  const adapter = ADAPTERS[provider];
  if (!adapter) throw new AiError('unknown', `No adapter for ${provider}.`);
  return adapter;
}

export async function generate(model: ResolvedModel, req: GenerateRequest, opts: CallOptions = {}): Promise<GenerateResult> {
  return adapterFor(model.provider).generate(model.model, model.key, req, opts);
}

export async function checkKey(provider: ProviderId, key: string, model: string, opts: CallOptions = {}): Promise<KeyCheck> {
  return adapterFor(provider).checkKey(model, key, opts);
}

export async function listModels(provider: ProviderId, key: string, opts: CallOptions = {}): Promise<string[]> {
  return adapterFor(provider).listModels(key, opts);
}

export function acceptsAudio(ref: ModelRef): boolean {
  return adapterFor(ref.provider).acceptsAudio(ref.model);
}

/** Providers that can turn speech into text on their own (used when the fast model cannot take audio). */
export function canTranscribe(provider: ProviderId): boolean {
  return typeof adapterFor(provider).transcribe === 'function';
}

export async function transcribe(provider: ProviderId, key: string, wavBase64: string, opts: CallOptions & { language?: string } = {}): Promise<string> {
  const adapter = adapterFor(provider);
  if (!adapter.transcribe) throw new AiError('audio_unsupported', `${provider} cannot transcribe audio.`, undefined, provider);
  return adapter.transcribe(key, wavBase64, opts);
}
