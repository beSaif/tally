/**
 * Chat memory on this account: short facts the person asked the chat to keep ("salary lands on
 * the 25th"). Every chat prompt carries them; Settings lists them and can remove them.
 */
import { effect, signal } from '@preact/signals';
import type { Memory } from '@shared/api';
import { api } from './api';
import { user } from './store';

export const memories = signal<Memory[]>([]);
export const memoriesLoaded = signal(false);

let loading: Promise<void> | null = null;
let lastUser: string | null | undefined;

effect(() => {
  const id = user.value?.id ?? null;
  if (id === lastUser) return;
  lastUser = id;
  memories.value = [];
  memoriesLoaded.value = false;
  loading = null;
});

/** Loads once per account; a failure leaves the list empty and is tried again next time. */
export function loadMemories(): Promise<void> {
  loading ??= Promise.resolve()
    .then(() => api.memories())
    .then((r) => {
      memories.value = r.memories;
      memoriesLoaded.value = true;
    })
    .catch(() => {
      loading = null;
    });
  return loading;
}

export async function addMemory(text: string): Promise<Memory> {
  const { memory } = await api.addMemory({ text });
  memories.value = [...memories.value.filter((m) => m.id !== memory.id), memory];
  return memory;
}

export async function forgetMemory(id: string): Promise<void> {
  await api.deleteMemory(id);
  memories.value = memories.value.filter((m) => m.id !== id);
}

/** The first 8 characters: what the chat calls a memory (and an entry, and a bill). */
export const shortId = (id: string): string => id.slice(0, 8);
