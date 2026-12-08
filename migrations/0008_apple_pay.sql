-- Apple Pay payments from an iOS Shortcuts "Transaction" automation, in two ways the person turns
-- on in Settings: open Tally with the payment filled in, or queue it here to review later.
ALTER TABLE settings ADD COLUMN pay_open INTEGER NOT NULL DEFAULT 0;
ALTER TABLE settings ADD COLUMN pay_inbox INTEGER NOT NULL DEFAULT 0;

-- The key in a person's shortcut link (POST /api/payments/incoming/<key>). Kept as it is, unlike
-- session tokens, so Settings can copy the link again on any device: it only lets its holder hand
-- Tally payments to review, never read anything. Making a new one replaces the old.
CREATE TABLE pay_tokens (
  user_id      TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  token        TEXT NOT NULL UNIQUE,
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER
);

-- Payments waiting to be reviewed. Deleted once logged or dismissed.
CREATE TABLE payments (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  merchant     TEXT NOT NULL,
  amount       TEXT NOT NULL,                      -- as the shortcut sent it ("CHF 23.40", "23,40 €")
  card         TEXT,
  occurred_at  TEXT,                               -- 'YYYY-MM-DDTHH:MM' local when the shortcut sent a time
  created_at   INTEGER NOT NULL
);
CREATE INDEX payments_user ON payments(user_id, created_at);
