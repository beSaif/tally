/**
 * Chat memory: short facts the person asked the chat to remember. Listed oldest first; at most
 * MAX_MEMORIES, since every chat prompt carries all of them.
 */
import { Hono } from 'hono';
import type { Memory } from '@shared/api';
import { MAX_MEMORIES, memoryInputSchema } from '@shared/schemas';
import type { AppEnv } from '../env';
import { notFound, readJson, validation } from '../lib/http';
import { nowMs, uuid } from '../lib/db';
import { requireUser } from '../lib/auth';

export const memoriesRoutes = new Hono<AppEnv>();

memoriesRoutes.get('/', requireUser, async (c) => {
  const { results } = await c.env.DB.prepare('SELECT id, text, created_at FROM memories WHERE user_id = ? ORDER BY created_at, id')
    .bind(c.var.user.id)
    .all<Memory>();
  return c.json({ memories: results });
});

memoriesRoutes.post('/', requireUser, async (c) => {
  const { text } = await readJson(c, memoryInputSchema);
  const userId = c.var.user.id;
  const count = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM memories WHERE user_id = ?').bind(userId).first<{ n: number }>();
  if ((count?.n ?? 0) >= MAX_MEMORIES) throw validation(`At most ${MAX_MEMORIES} memories; forget one first`);
  const memory: Memory = { id: uuid(), text, created_at: nowMs() };
  await c.env.DB.prepare('INSERT INTO memories (id, user_id, text, created_at) VALUES (?, ?, ?, ?)').bind(memory.id, userId, memory.text, memory.created_at).run();
  return c.json({ memory }, 201);
});

memoriesRoutes.delete('/:id', requireUser, async (c) => {
  const res = await c.env.DB.prepare('DELETE FROM memories WHERE id = ? AND user_id = ?').bind(c.req.param('id'), c.var.user.id).run();
  if (!res.meta.changes) throw notFound('No such memory');
  return c.body(null, 204);
});
