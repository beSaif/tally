import { describe, expect, it } from 'vitest';
import type { Memory } from '@shared/api';
import { MAX_MEMORIES } from '@shared/schemas';
import { api, signup } from './helpers';

const list = async (cookie: string) => ((await (await api('/api/memories', { cookie })).json()) as { memories: Memory[] }).memories;

describe('chat memories', () => {
  it('adds, lists oldest first, and forgets', async () => {
    const s = await signup();
    const a = await api('/api/memories', { body: { text: '  Salary lands on the 25th ' }, cookie: s.cookie });
    expect(a.status).toBe(201);
    const first = ((await a.json()) as { memory: Memory }).memory;
    expect(first.text).toBe('Salary lands on the 25th');
    await api('/api/memories', { body: { text: 'Leave rent out of analyses' }, cookie: s.cookie });
    expect((await list(s.cookie)).map((m) => m.text)).toEqual(['Salary lands on the 25th', 'Leave rent out of analyses']);
    expect((await api(`/api/memories/${first.id}`, { method: 'DELETE', cookie: s.cookie })).status).toBe(204);
    expect((await list(s.cookie)).map((m) => m.text)).toEqual(['Leave rent out of analyses']);
    expect((await api(`/api/memories/${first.id}`, { method: 'DELETE', cookie: s.cookie })).status).toBe(404);
  });

  it('keeps each person to their own memories and refuses empty or too many', async () => {
    const a = await signup();
    const b = await signup();
    const res = await api('/api/memories', { body: { text: 'mine' }, cookie: a.cookie });
    const { memory } = (await res.json()) as { memory: Memory };
    expect(await list(b.cookie)).toEqual([]);
    expect((await api(`/api/memories/${memory.id}`, { method: 'DELETE', cookie: b.cookie })).status).toBe(404);
    expect((await api('/api/memories', { body: { text: '   ' }, cookie: a.cookie })).status).toBe(400);
    for (let i = 1; i < MAX_MEMORIES; i++) await api('/api/memories', { body: { text: `fact ${i}` }, cookie: a.cookie });
    expect((await api('/api/memories', { body: { text: 'one too many' }, cookie: a.cookie })).status).toBe(400);
  });
});
