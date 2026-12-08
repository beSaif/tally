-- Things the person asked the chat to remember ("my salary lands on the 25th", "leave rent out of
-- analyses"). The chat reads them into its system prompt; Settings lists them and can remove them.
CREATE TABLE memories (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text       TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX memories_user ON memories(user_id, created_at);
