-- One entry can be a fixed cost on its own (a yearly insurance premium logged under Health), so
-- it is set aside from the month's budget up front instead of landing on the week it was paid.
-- An entry is a fixed cost when this is 1, when it paid a bill, or when its category is fixed.
ALTER TABLE entries ADD COLUMN fixed INTEGER NOT NULL DEFAULT 0;
