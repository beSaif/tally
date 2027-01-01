-- What a receipt lists, line by line, under the entry it belongs to. The entry's own amount stays
-- the only thing totals and budgets count; items only say what it was made of.
-- name: as printed ("M-Drink Milch 1L"); product: what it is called across shops ("Milk"), with
-- product_key (case and accents folded) to compare by. amount_cents: the whole line, in the entry's
-- currency; NULL when the price is not known, negative for a discount. unit: pcs | kg | l.
CREATE TABLE entry_items (
  id           TEXT PRIMARY KEY,
  entry_id     TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  position     INTEGER NOT NULL,
  name         TEXT NOT NULL,
  product      TEXT NOT NULL,
  product_key  TEXT NOT NULL,
  quantity     REAL NOT NULL DEFAULT 1 CHECK (quantity > 0),
  unit         TEXT NOT NULL DEFAULT 'pcs',
  amount_cents INTEGER,
  fresh        INTEGER NOT NULL DEFAULT 0    -- does not keep for a month: buy it weekly
);
CREATE INDEX entry_items_entry ON entry_items(entry_id, position);

-- "Nothing to convert here": an old receipt note the person skipped, so it is not offered again.
ALTER TABLE entries ADD COLUMN items_skipped INTEGER NOT NULL DEFAULT 0;

-- The grocery list of a month. checked: NULL follows what was bought that month, 1 / 0 is the
-- person's own tick. price_cents: expected price of one unit, in the person's currency.
CREATE TABLE plan_items (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  month       TEXT NOT NULL,                 -- 'YYYY-MM'
  product     TEXT NOT NULL,
  product_key TEXT NOT NULL,
  quantity    REAL NOT NULL CHECK (quantity > 0),
  unit        TEXT NOT NULL DEFAULT 'pcs',
  price_cents INTEGER,
  fresh       INTEGER NOT NULL DEFAULT 0,
  checked     INTEGER,
  created_at  INTEGER NOT NULL,
  UNIQUE (user_id, month, product_key, unit)
);
