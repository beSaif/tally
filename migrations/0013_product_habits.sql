-- About how many days what this line bought lasts, as the AI estimated it from the receipt; NULL
-- when not known (and on every line stored before this).
ALTER TABLE entry_items ADD COLUMN lasts_days INTEGER;

-- How often the person wants a product on the list. No row: Tally decides from the receipts.
CREATE TABLE product_habits (
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_key TEXT NOT NULL,
  product     TEXT NOT NULL,
  habit       TEXT NOT NULL CHECK (habit IN ('monthly', 'sometimes', 'never')),
  PRIMARY KEY (user_id, product_key)
);

-- "Every month" products already put on a month's list: taken off by hand, they stay off.
CREATE TABLE plan_seeded (
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  month       TEXT NOT NULL,                 -- 'YYYY-MM'
  product_key TEXT NOT NULL,
  PRIMARY KEY (user_id, month, product_key)
);
