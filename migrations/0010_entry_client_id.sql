-- The device's own id for an entry it saved, so a retry (a save sent again after the connection
-- dropped, or an offline outbox flushed) never stores the same entry twice. NULL for entries made
-- without one; SQLite treats NULLs as distinct, so the unique index only binds real ids.
ALTER TABLE entries ADD COLUMN client_id TEXT;
CREATE UNIQUE INDEX entries_user_client ON entries(user_id, client_id);
