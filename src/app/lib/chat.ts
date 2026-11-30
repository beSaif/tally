/**
 * Finance chat (CONTRACT — owned by the chat worker; exported signatures frozen).
 * Capture hands questions here; the /chat screen renders `chat`.
 */
import { signal } from '@preact/signals';

export type Depth = 'quick' | 'deep';

export type ChatTurn =
  | { id: string; role: 'user'; text: string; depth: Depth }
  | { id: string; role: 'assistant'; text: string; depth: Depth; status: 'thinking' | 'done' | 'error'; modelLabel: string | null; errorKey?: string };

export const chat = signal<ChatTurn[]>([]);

/** Ask a question in the chat (keeps the conversation). Resolves when the answer is in. */
export async function sendChat(_question: string, _depth: Depth): Promise<void> {
  /* implemented by the chat worker */
}

/** Start or continue the chat with this question and show the chat screen. */
export function openChat(question: string, depth: Depth): void {
  void sendChat(question, depth);
}

export function resetChat(): void {
  chat.value = [];
}
