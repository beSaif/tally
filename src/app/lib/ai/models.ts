/**
 * Default models per provider and tier. Every choice is editable in Settings (and Settings offers
 * the live list from the provider), so these only need to be sensible starting points.
 */
import { DEFAULT_MODEL } from '@shared/constants';
import type { ProviderId, Tier } from './types';

export const DEFAULT_MODELS: Record<ProviderId, Record<Tier, string>> = {
  gemini: { fast: DEFAULT_MODEL, deep: 'gemini-3.1-pro-preview' },
  openai: { fast: 'gpt-5.4-mini', deep: 'gpt-5.4' },
  anthropic: { fast: 'claude-haiku-5-5', deep: 'claude-sonnet-5-5' },
};

export const PROVIDER_LABELS: Record<ProviderId, string> = { gemini: 'Google Gemini', openai: 'OpenAI', anthropic: 'Anthropic' };

/** Short label for chat bubbles: "claude-haiku-5-5" → "claude-haiku-5-5", "models/gemini-2.5-flash" → "gemini-2.5-flash". */
export function modelLabel(model: string): string {
  return model.trim().replace(/^models\//, '');
}
