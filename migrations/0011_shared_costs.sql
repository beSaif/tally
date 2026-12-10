-- Shared costs: "dinner 92, half for Marc" logs 46 as the person's own expense (amount_cents, so
-- totals and budgets count only their share) and keeps the other 46 here as owed by Marc.
-- split_with: who owes it (as typed; balances group names case-insensitively); NULL: not shared.
-- settled_at: when "Settled" cleared it (Unix ms); NULL while it is still owed.
ALTER TABLE entries ADD COLUMN split_with TEXT;
ALTER TABLE entries ADD COLUMN owed_cents INTEGER NOT NULL DEFAULT 0 CHECK (owed_cents >= 0);
ALTER TABLE entries ADD COLUMN settled_at INTEGER;
-- Home reads what is still owed on every visit.
CREATE INDEX entries_user_owed ON entries(user_id, split_with) WHERE split_with IS NOT NULL AND settled_at IS NULL;
